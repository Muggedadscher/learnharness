import Foundation
import Testing
@testable import LearnHarness

struct ServerAddressTests {
	@Test(arguments: [
		("learn.example.org", "https://learn.example.org"),
		(" HTTPS://Learn.Example.org:443/ ", "https://learn.example.org"),
		("https://learn.example.org:8443", "https://learn.example.org:8443"),
		("192.168.1.20:3000", "http://192.168.1.20:3000"),
		("http://nas.local/", "http://nas.local"),
		("nas:3000", "http://nas:3000"),
		("100.64.1.2:3000", "http://100.64.1.2:3000"),
	]) func accepts(input: String, origin: String) throws {
		#expect(try ServerAddress(input).origin.absoluteString == origin)
	}

	@Test(arguments: [
		"", "  ", "https://", "ftp://nas", "javascript:alert(1)", "https://user:pw@nas", "https://learn.example.org/files", "https://learn.example.org/?a=1",
		"http://learn.example.org", "learn.example.org:3000", "http://8.8.8.8", "http://192.169.1.1", "http://172.32.0.1", "http://192.168.1.20.example.org", "http://evil-ts.net",
	]) func refuses(input: String) {
		#expect(throws: ServerAddress.Problem.self) { try ServerAddress(input) }
	}

	@Test func visitsOnlyTheSignInPageItWasSentTo() throws {
		let server = try ServerAddress("https://learn.example.org")
		#expect(SignInVisit(startingAt: URL(string: "https://learn.example.org/files")!, server: server) == nil)
		#expect(SignInVisit(startingAt: URL(string: "https://evil.example/auth/opencloud/start")!, server: server) == nil)
		var visit = try #require(SignInVisit(startingAt: URL(string: "https://learn.example.org/auth/opencloud/start?state=a")!, server: server))
		let answers = [
			"http://cloud.example.org/", "https://cloud.example.org/signin/v1/identifier?a=1", "https://cloud.example.org/signin/v1/consent",
			"https://evil.example/", "https://cloud.example.org:8443/",
		].map { visit.allows(URL(string: $0)!) }
		#expect(answers == [false, true, true, false, false])
	}

	@Test func knowsItsOwnPages() throws {
		let server = try ServerAddress("https://learn.example.org")
		#expect(server.contains(URL(string: "https://learn.example.org:443/files")))
		for other in ["http://learn.example.org/", "https://learn.example.org:8443/", "https://learn.example.org.evil.example/", "https://evil.example/learn.example.org"] {
			#expect(!server.contains(URL(string: other)))
		}
		#expect(!server.contains(nil))
	}

	@Test func keepsNamesIntactInAddresses() throws {
		let server = try ServerAddress("https://learn.example.org")
		let url = server.url("/api/files/content", query: [("path", "BW/Übungen"), ("name", "A+B & C=1?.pdf")])
		#expect(url.absoluteString == "https://learn.example.org/api/files/content?path=BW%2F%C3%9Cbungen&name=A%2BB%20%26%20C%3D1%3F.pdf")
	}

	@Test func findsTheOpenStudyFolder() throws {
		let server = try ServerAddress("https://learn.example.org")
		func folder(_ page: String) -> String? { server.openStudyFolder(in: URL(string: page)) }
		#expect(folder("https://learn.example.org/files?path=BW%2FSemester+4%2B") == "BW/Semester 4+")
		#expect(folder("https://learn.example.org/files") == "")
		#expect(folder("https://learn.example.org/files?trash=1") == "")
		#expect(folder("https://learn.example.org/") == nil)
		#expect(folder("https://evil.example/files?path=BW") == nil)
	}
}
