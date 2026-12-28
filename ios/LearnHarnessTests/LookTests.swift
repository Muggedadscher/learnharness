import Testing
@testable import LearnHarness

struct LookTests {
	@Test func readsTheColoursThePageLeft() throws {
		let look = try #require(Look("light.eff1f5.4c4f69.e6e9ef.6c6f85.ccd0da.d20f39"))
		#expect(!look.isDark)
		#expect(look.components(5) == [210.0 / 255, 15.0 / 255, 57.0 / 255])
		#expect(Look.standard.isDark)
	}

	@Test(arguments: ["", "dark", "light.eff1f5", "blue.141414.e6e6e6.1c1c1c.8d8d8d.434343.ef4444", "dark.141414.e6e6e6.1c1c1c.8d8d8d.434343.ef4444;x"])
	func ignoresAnythingElse(text: String) { #expect(Look(text) == nil) }
}
