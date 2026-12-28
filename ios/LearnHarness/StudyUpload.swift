import Foundation

/// One file on its way into the study folder, sent with the page's sign-in.
/// The server never overwrites: a name that is taken gets a number.
@MainActor
@Observable
final class StudyUpload: NSObject {
	let file: URL
	private let folder: String
	private let server: ServerAddress
	private(set) var progress = 0.0
	@ObservationIgnored private var running: Task<Void, Error>?

	init(file: URL, folder: String, server: ServerAddress) {
		self.file = file
		self.folder = folder
		self.server = server
	}

	func cancel() { running?.cancel() }

	func run(cookies: [HTTPCookie]) async throws {
		let task = Task { try await send(cookies) }
		running = task
		do { try await task.value }
		catch let error as URLError where error.code == .cancelled { throw ServerAddress.Problem("Abgebrochen.") }
	}

	private func send(_ cookies: [HTTPCookie]) async throws {
		// The quiet part at the end is the server handing the file to OpenCloud.
		var request = URLRequest(url: server.url("/api/files/content", query: [("path", folder), ("name", file.lastPathComponent)]), timeoutInterval: 600)
		request.httpMethod = "POST"
		request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
		request.setValue(server.origin.absoluteString, forHTTPHeaderField: "Origin")
		let own = cookies.filter { $0.domain == server.origin.host() && (!$0.isSecure || server.origin.scheme == "https") }
		for (field, value) in HTTPCookie.requestHeaderFields(with: own) { request.setValue(value, forHTTPHeaderField: field) }
		let configuration = URLSessionConfiguration.ephemeral
		configuration.httpShouldSetCookies = false
		let session = URLSession(configuration: configuration)
		defer { session.finishTasksAndInvalidate() }
		let (data, response) = try await session.upload(for: request, fromFile: file, delegate: self)
		let status = (response as? HTTPURLResponse)?.statusCode ?? 0
		guard status != 200 else { return }
		if status == 401 { throw ServerAddress.Problem("Melde dich in LearnHarness an und versuche es dann erneut.") }
		throw ServerAddress.Problem((try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? "Der Server antwortet mit Fehler \(status).")
	}
}

extension StudyUpload: URLSessionTaskDelegate {
	nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
		guard totalBytesExpectedToSend > 0 else { return }
		let share = Double(totalBytesSent) / Double(totalBytesExpectedToSend)
		Task { @MainActor in progress = max(progress, share) }
	}

	/// A redirect would send the file and the sign-in somewhere else.
	nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
}
