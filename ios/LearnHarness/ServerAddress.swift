import Foundation

/// The one server this app shows: a bare http(s) origin, like the desktop
/// app's "Connect to Server…". Info.plist lets http through only to the
/// private addresses listed here, so keep both lists in step.
struct ServerAddress: Equatable, Sendable {
	struct Problem: LocalizedError, Equatable {
		let errorDescription: String?
		init(_ text: String) { errorDescription = text }
	}

	let origin: URL

	/// "192.168.1.20:3000" is taken as http, "learn.example.org" as https.
	init(_ input: String) throws {
		let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !text.isEmpty else { throw Problem("Gib die Adresse deines Servers ein.") }
		let hasScheme = text.range(of: "^[a-z][a-z0-9+.-]*://", options: [.regularExpression, .caseInsensitive]) != nil
		let hasPort = text.range(of: ":[0-9]+/?$", options: .regularExpression) != nil
		guard let parts = URLComponents(string: hasScheme ? text : "\(hasPort ? "http" : "https")://\(text)"),
		      let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty
		else { throw Problem("Das ist keine gültige Adresse.") }
		guard scheme == "http" || scheme == "https" else { throw Problem("Die Adresse muss mit https:// oder http:// beginnen.") }
		guard parts.user == nil, parts.password == nil, ["", "/"].contains(parts.path), parts.query == nil, parts.fragment == nil
		else { throw Problem("Gib nur die Adresse des Servers ein, ohne Pfad und ohne Zugangsdaten.") }
		guard scheme == "https" || Self.isPrivate(host) else { throw Problem("Außerhalb deines eigenen Netzes geht nur https://.") }
		var origin = URLComponents()
		origin.scheme = scheme
		origin.host = host
		if let port = parts.port, port != Self.defaultPort(scheme) { origin.port = port }
		guard let url = origin.url else { throw Problem("Das ist keine gültige Adresse.") }
		self.origin = url
	}

	static let privateDomains = ["local", "fritz.box", "home.arpa", "ts.net"]

	static func isPrivate(_ host: String) -> Bool {
		let octets = host.split(separator: ".", omittingEmptySubsequences: false).map { UInt8($0) }
		if octets.count == 4, let a = octets[0], let b = octets[1], octets[2] != nil, octets[3] != nil {
			return a == 10 || a == 127 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) || (a == 100 && (64...127).contains(b))
		}
		if host.contains(":") { return false }
		return !host.contains(".") || privateDomains.contains { host.hasSuffix(".\($0)") }
	}

	private static func defaultPort(_ scheme: String?) -> Int { scheme == "https" ? 443 : 80 }

	func contains(_ url: URL?) -> Bool {
		guard let url, let scheme = url.scheme?.lowercased() else { return false }
		return scheme == origin.scheme && url.host()?.lowercased() == origin.host()
			&& (url.port ?? Self.defaultPort(scheme)) == (origin.port ?? Self.defaultPort(scheme))
	}

	/// Values are encoded strictly: a "+" or "&" in a file name must survive.
	func url(_ path: String, query: [(String, String)] = []) -> URL {
		var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
		parts.path = path
		if !query.isEmpty {
			let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
			parts.percentEncodedQuery = query.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: allowed)!)" }.joined(separator: "&")
		}
		return parts.url!
	}

	/// The study folder the Files page shows, "" for its top; nil on other pages.
	func openStudyFolder(in page: URL?) -> String? {
		guard let page, contains(page), page.path() == "/files" else { return nil }
		// The page writes its address with URLSearchParams, where "+" is a space.
		let query = page.query(percentEncoded: true)?.split(separator: "&").first { $0.hasPrefix("path=") }
		return query.flatMap { String($0.dropFirst(5)).replacingOccurrences(of: "+", with: " ").removingPercentEncoding } ?? ""
	}
}
