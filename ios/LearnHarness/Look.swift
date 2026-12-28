import SwiftUI

/// The colours of the theme last used on this iPhone, so that the app's own
/// screens look like the page around them. The page leaves them in a cookie
/// (components/account.ts); gateway/pages.ts reads the same one.
struct Look: Equatable, Sendable {
	static let cookie = "lh_look"
	static let standard = Look("dark.141414.e6e6e6.1c1c1c.8d8d8d.434343.ef4444")!

	let text: String
	let isDark: Bool
	private let values: [UInt32]

	init?(_ text: String) {
		guard text.range(of: #"^(dark|light)(\.[0-9a-f]{6}){6}$"#, options: .regularExpression) != nil else { return nil }
		let parts = text.split(separator: ".")
		self.text = text
		isDark = parts[0] == "dark"
		values = parts.dropFirst().map { UInt32($0, radix: 16)! }
	}

	/// Red, green and blue from 0 to 1.
	func components(_ index: Int) -> [Double] { [16, 8, 0].map { Double(values[index] >> $0 & 0xff) / 255 } }
	private func color(_ index: Int) -> Color {
		let parts = components(index)
		return Color(red: parts[0], green: parts[1], blue: parts[2])
	}
	var background: Color { color(0) }
	var foreground: Color { color(1) }
	var card: Color { color(2) }
	var muted: Color { color(3) }
	var border: Color { color(4) }
	var error: Color { color(5) }
}

extension Font {
	static let lhTitle = Font.custom("CMUSerif-Bold", size: 25, relativeTo: .title)
	static let lhProse = Font.custom("LHProse-Regular", size: 16, relativeTo: .body)
	static let lhLabel = Font.custom("LHMono-Regular", size: 11, relativeTo: .caption2)
	static let lhNote = Font.custom("LHMono-Regular", size: 12.5, relativeTo: .caption)
	static let lhButton = Font.custom("LHMono-Medium", size: 12.5, relativeTo: .caption)
}

/// The app's own screens, laid out like the server's sign-in page.
struct Screen<Content: View>: View {
	let look: Look
	let title: String
	let text: String
	@ViewBuilder let content: Content

	var body: some View {
		GeometryReader { space in
			ScrollView {
				VStack(spacing: 0) {
					Mark(look: look).frame(width: 44, height: 44).padding(.bottom, 14)
					Text(title).font(.lhTitle).tracking(-0.6).foregroundStyle(look.foreground)
						.accessibilityAddTraits(.isHeader)
					Text(text).font(.lhProse).foregroundStyle(look.muted).padding(.top, 6)
					content.padding(.top, 24)
				}
				.multilineTextAlignment(.center)
				.frame(maxWidth: 352)
				.padding(.horizontal, 16)
				.padding(.vertical, 24)
				.frame(maxWidth: .infinity, minHeight: space.size.height)
			}
			.scrollBounceBehavior(.basedOnSize)
			.scrollDismissesKeyboard(.interactively)
		}
		.background(look.background.ignoresSafeArea())
	}
}

/// components/lh-mark.tsx, drawn in a square of 44 points.
struct Mark: View {
	let look: Look

	var body: some View {
		ZStack {
			Circle().stroke(Color(white: 0.58), lineWidth: 2.5).frame(width: 33.6, height: 33.6)
			Circle().fill(look.background).stroke(look.foreground, lineWidth: 2.5).frame(width: 18, height: 18).offset(x: 11.7, y: -11.7)
			Circle().fill(look.foreground).frame(width: 20.5, height: 20.5).offset(x: -11.7, y: 11.7)
		}
		.frame(width: 44, height: 44)
		.accessibilityHidden(true)
	}
}

struct LookButton: ButtonStyle {
	let look: Look
	var primary = false
	@Environment(\.isEnabled) private var enabled

	func makeBody(configuration: Configuration) -> some View {
		configuration.label
			.font(.lhButton)
			.foregroundStyle(primary ? look.background : look.foreground)
			.frame(maxWidth: .infinity, minHeight: 44)
			.background(primary ? look.foreground : look.foreground.opacity(configuration.isPressed ? 0.08 : 0), in: .rect(cornerRadius: 8))
			.overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(primary ? look.foreground : look.border) }
			.contentShape(.rect(cornerRadius: 8))
			.opacity(!enabled ? 0.5 : primary && configuration.isPressed ? 0.9 : 1)
	}
}

extension View {
	func lookCard(_ look: Look) -> some View {
		padding(20)
			.background(look.card, in: .rect(cornerRadius: 8))
			.overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(look.border) }
	}
}
