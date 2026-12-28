import Foundation

/// The way to OpenCloud's sign-in and back. It begins with the server's own
/// start address, whose redirect names the site; only that site may be shown.
struct SignInVisit {
	static let start = "/auth/opencloud/start"
	private var site: URL?

	init?(startingAt url: URL, server: ServerAddress) {
		guard server.contains(url), url.path == Self.start else { return nil }
	}

	mutating func allows(_ url: URL) -> Bool {
		guard url.scheme == "https", let host = url.host() else { return false }
		if site == nil { site = url }
		return site?.host() == host && site?.port == url.port
	}
}
