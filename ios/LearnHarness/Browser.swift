import SwiftUI
import WebKit

/// The server's phone layout in a web view, plus what a web page cannot do on
/// an iPhone: previewing and sharing files, and taking files from other apps.
@MainActor
@Observable
final class Browser: NSObject {
	let server: ServerAddress
	private(set) var problem: String?
	private(set) var loading = true
	private(set) var upload: StudyUpload?
	@ObservationIgnored var pageLoaded: () -> Void = {}
	@ObservationIgnored private var incoming: [URL] = []
	@ObservationIgnored private var asking = false
	/// Connecting OpenCloud: its sign-in page, once the server has sent us there.
	@ObservationIgnored private var signIn: SignInVisit?
	@ObservationIgnored private var downloads: [ObjectIdentifier: URL] = [:]
	@ObservationIgnored private var preview: FilePreview?
	@ObservationIgnored private(set) lazy var webView = makeWebView()

	init(server: ServerAddress) {
		self.server = server
		super.init()
	}

	private func makeWebView() -> WKWebView {
		let configuration = WKWebViewConfiguration()
		// The persistent store keeps the sign-in across launches.
		configuration.websiteDataStore = .default()
		configuration.allowsInlineMediaPlayback = true
		configuration.applicationNameForUserAgent = "Mobile/15E148 LearnHarness-iOS"
		let webView = WKWebView(frame: .zero, configuration: configuration)
		webView.navigationDelegate = self
		webView.uiDelegate = self
		webView.allowsBackForwardNavigationGestures = true
		webView.isOpaque = false
		webView.backgroundColor = .clear
		// The page draws up to the screen edges and scrolls inside itself.
		webView.scrollView.contentInsetAdjustmentBehavior = .never
		webView.scrollView.bounces = false
		#if DEBUG
		webView.isInspectable = true
		#endif
		webView.load(URLRequest(url: server.origin))
		return webView
	}

	/// The failed page stays the web view's address only if it once loaded.
	func retry() {
		problem = nil
		loading = true
		if webView.url == nil { webView.load(URLRequest(url: server.origin)) } else { webView.reload() }
	}

	func becameActive() {
		if problem != nil { retry() }
		handleNextFile()
	}

	fileprivate func failed(_ error: Error) {
		let error = error as NSError
		// A newer navigation or a download took over; the page is still fine.
		if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
		if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
		loading = false
		problem = connectionHelp(error)
	}

	// MARK: Files from other apps

	func receive(_ file: URL) {
		incoming.append(file)
		handleNextFile()
	}

	private func handleNextFile() {
		guard !asking, upload == nil, let file = incoming.first, webView.window != nil else { return }
		asking = true
		let folder = server.openStudyFolder(in: webView.url) ?? ""
		let target = folder.isEmpty ? "your study folder" : "the folder “\(folder)”"
		ask("Upload “\(file.lastPathComponent)”?", "It goes into \(target).", actions: [("Cancel", .cancel), ("Upload", .default)]) { [weak self] choice in
			guard let self else { return }
			asking = false
			if choice == 1 { send(file, to: folder) } else { finish(file) }
		}
	}

	private func send(_ file: URL, to folder: String) {
		let upload = StudyUpload(file: file, folder: folder, server: server)
		self.upload = upload
		Task {
			do {
				let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
				try await upload.run(cookies: cookies)
				self.upload = nil
				finish(file)
				if incoming.isEmpty { webView.load(URLRequest(url: server.url("/files", query: folder.isEmpty ? [] : [("path", folder)]))) }
			} catch {
				self.upload = nil
				asking = true
				ask("“\(file.lastPathComponent)” was not uploaded", error.localizedDescription, actions: [("Discard", .cancel), ("Try Again", .default)]) { [self] choice in
					asking = false
					if choice == 1 { send(file, to: folder) } else { finish(file) }
				}
			}
		}
	}

	/// iOS copies a shared file into the app; that copy is ours to remove.
	private func finish(_ file: URL) {
		incoming.removeAll { $0 == file }
		try? FileManager.default.removeItem(at: file)
		handleNextFile()
	}

	// MARK: Native dialogs

	private var top: UIViewController? {
		var controller = webView.window?.rootViewController
		while let next = controller?.presentedViewController, !next.isBeingDismissed { controller = next }
		return controller
	}

	fileprivate func show(_ controller: UIViewController) {
		if let popover = controller.popoverPresentationController {
			popover.sourceView = webView
			popover.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 0, height: 0)
			popover.permittedArrowDirections = []
		}
		top?.present(controller, animated: true)
	}

	/// Answers with the index of the chosen action; without a screen, the first.
	fileprivate func ask(_ title: String?, _ message: String?, actions: [(String, UIAlertAction.Style)], answer: @escaping (Int) -> Void) {
		guard top != nil else { return answer(0) }
		let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
		for (index, action) in actions.enumerated() {
			alert.addAction(UIAlertAction(title: action.0, style: action.1) { _ in answer(index) })
		}
		show(alert)
	}

	fileprivate func tell(_ title: String, _ message: String) {
		ask(title, message, actions: [("OK", .default)]) { _ in }
	}
}

// MARK: - Staying on the server

extension Browser: WKNavigationDelegate {
	func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
		if action.shouldPerformDownload { return .download }
		guard action.targetFrame?.isMainFrame ?? true, let url = action.request.url else { return .allow }
		if server.contains(url) || url.scheme == "about" {
			signIn = SignInVisit(startingAt: url, server: server)
			return .allow
		}
		if signIn?.allows(url) == true { return .allow }
		openOutside(url)
		return .cancel
	}

	func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
		let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
		return response.canShowMIMEType && !disposition.lowercased().hasPrefix("attachment") ? .allow : .download
	}

	func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
	func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

	func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
		problem = nil
		loading = false
	}
	func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
		pageLoaded()
		handleNextFile()
	}
	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
	func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
	/// iOS reclaims the page's process in the background.
	func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { retry() }

	private func openOutside(_ url: URL) {
		if ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased()) { UIApplication.shared.open(url) }
	}
}

extension Browser: WKUIDelegate {
	/// target="_blank": the server's files open in the system preview.
	func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
		guard let url = action.request.url else { return nil }
		if !server.contains(url) { openOutside(url) }
		else if url.path().hasPrefix("/api/") { Task { await webView.startDownload(using: action.request).delegate = self } }
		else { webView.load(action.request) }
		return nil
	}

	/// Dictation. iOS itself still asks once for the microphone.
	func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
		frame.isMainFrame && type == .microphone && server.contains(webView.url) ? .grant : .deny
	}

	func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
		await withCheckedContinuation { done in ask(nil, message, actions: [("OK", .default)]) { _ in done.resume() } }
	}

	func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
		await withCheckedContinuation { done in
			ask(nil, message, actions: [("Cancel", .cancel), ("OK", .default)]) { done.resume(returning: $0 == 1) }
		}
	}
}

// MARK: - Previewing and sharing files

extension Browser: WKDownloadDelegate {
	func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
		if let status = (response as? HTTPURLResponse)?.statusCode, status >= 400 {
			tell("Could not load the file", status == 401 ? "Please sign in again first." : "The server answered with error \(status).")
			return nil
		}
		let folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
		do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
		catch { tell("Could not load the file", error.localizedDescription); return nil }
		let file = folder.appending(path: (suggestedFilename as NSString).lastPathComponent)
		downloads[ObjectIdentifier(download)] = file
		return file
	}

	func downloadDidFinish(_ download: WKDownload) {
		guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
		let preview = FilePreview(file: file)
		self.preview = preview
		show(preview.controller())
	}

	func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
		guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
		try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
		tell("Could not load the file", error.localizedDescription)
	}
}

// MARK: - Screen

struct BrowserView: View {
	let browser: Browser
	let look: Look
	let changeServer: () -> Void

	var body: some View {
		ZStack {
			look.background.ignoresSafeArea()
			// The page itself makes room for the notch and the keyboard.
			WebViewHost(browser: browser).ignoresSafeArea().opacity(browser.problem == nil ? 1 : 0)
			if let problem = browser.problem {
				Screen(look: look, title: "Can't reach the server", text: problem) {
					VStack(spacing: 12) {
						Button("Try again", action: browser.retry).buttonStyle(LookButton(look: look, primary: true))
						Button("Change server", action: changeServer).buttonStyle(LookButton(look: look))
					}
				}
			} else if browser.loading {
				ProgressView().tint(look.muted)
			}
			if let upload = browser.upload {
				VStack(spacing: 12) {
					Text(upload.file.lastPathComponent).font(.lhProse).foregroundStyle(look.foreground).lineLimit(2)
					ProgressView(value: upload.progress).tint(look.foreground)
					Button("Cancel", role: .cancel, action: upload.cancel).buttonStyle(LookButton(look: look))
				}
				.frame(maxWidth: 260)
				.lookCard(look)
			}
		}
	}

	private struct WebViewHost: UIViewRepresentable {
		let browser: Browser
		func makeUIView(context: Context) -> WKWebView { browser.webView }
		func updateUIView(_ view: WKWebView, context: Context) {}
	}
}
