import SwiftUI

@main
struct LearnHarnessApp: App {
	@State private var model = AppModel()
	@Environment(\.scenePhase) private var phase

	var body: some Scene {
		WindowGroup {
			Group {
				if let browser = model.browser {
					BrowserView(browser: browser, look: model.look, changeServer: model.askForServer).id(ObjectIdentifier(browser))
				} else {
					ConnectView(model: model)
				}
			}
			// Also the status bar: it lies on the page's colours.
			.preferredColorScheme(model.look.isDark ? .dark : .light)
			.onOpenURL { model.open($0) }
			.onChange(of: phase) { if phase == .active { model.becameActive() } else { model.rememberLook() } }
		}
	}
}

/// Which server is shown. The address is a plain setting, so it can also be
/// changed under Settings > Apps > LearnHarness (Settings.bundle). A build can
/// bring its own (LH_SERVER in Config.xcconfig), used until one is set.
@MainActor
@Observable
final class AppModel {
	private static let key = "server", lookKey = "look"
	private static let builtIn = (Bundle.main.object(forInfoDictionaryKey: "LHServer") as? String).flatMap { try? ServerAddress($0) }
	private(set) var look = UserDefaults.standard.string(forKey: AppModel.lookKey).flatMap(Look.init) ?? .standard
	private(set) var browser: Browser?
	/// What the address form starts with.
	private(set) var input = ""
	/// Files other apps handed over before a server was set.
	@ObservationIgnored private var waiting: [URL] = []

	init() { readSetting() }

	func becameActive() {
		readSetting()
		browser?.becameActive()
	}

	func askForServer() {
		input = browser?.server.origin.absoluteString ?? input
		browser = nil
	}

	func save(_ server: ServerAddress) {
		UserDefaults.standard.set(server.origin.absoluteString, forKey: Self.key)
		show(server)
	}

	func open(_ file: URL) {
		guard file.isFileURL else { return }
		if let browser { browser.receive(file) } else { waiting.append(file) }
	}

	/// The page changes its colours without loading anew, so this is also asked
	/// when the app is left.
	func rememberLook() {
		guard let browser else { return }
		Task {
			let cookies = await browser.webView.configuration.websiteDataStore.httpCookieStore.allCookies()
			let cookie = cookies.first { $0.name == Look.cookie && $0.domain == browser.server.origin.host() }
			// Without the cookie, the sign-in page has its standard colours, too.
			let look = cookie.flatMap { Look($0.value) } ?? .standard
			guard look != self.look else { return }
			self.look = look
			UserDefaults.standard.set(look.text, forKey: Self.lookKey)
		}
	}

	private func readSetting() {
		let saved = UserDefaults.standard.string(forKey: Self.key) ?? ""
		let text = saved.isEmpty ? Self.builtIn?.origin.absoluteString ?? "" : saved
		guard text != input || browser != nil else { return }
		if let server = try? ServerAddress(text) {
			if server != browser?.server { show(server) }
		} else {
			input = text
			browser = nil
		}
	}

	private func show(_ server: ServerAddress) {
		input = server.origin.absoluteString
		let browser = Browser(server: server)
		browser.pageLoaded = { [weak self] in self?.rememberLook() }
		self.browser = browser
		waiting.forEach(browser.receive)
		waiting = []
	}
}
