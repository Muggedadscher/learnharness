import SwiftUI

struct ConnectView: View {
	let model: AppModel
	@State private var input = ""
	@State private var problem: String?
	@State private var checking = false

	@FocusState private var typing: Bool

	private var look: Look { model.look }
	private var isEmpty: Bool { input.trimmingCharacters(in: .whitespaces).isEmpty }

	var body: some View {
		Screen(look: look, title: "LearnHarness", text: "Connect to your server.") {
			VStack(alignment: .leading, spacing: 0) {
				if let problem {
					Text(problem).font(.lhNote).foregroundStyle(look.error)
						.multilineTextAlignment(.leading)
						.padding(.horizontal, 12).padding(.vertical, 8)
						.frame(maxWidth: .infinity, alignment: .leading)
						.overlay { RoundedRectangle(cornerRadius: 4).strokeBorder(look.error.opacity(0.4)) }
						.padding(.bottom, 16)
				}
				Text("SERVER ADDRESS").font(.lhLabel).tracking(1.1).foregroundStyle(look.muted)
					.accessibilityHidden(true)
				TextField("", text: $input, prompt: Text("learn.example.org").foregroundStyle(look.muted.opacity(0.6)))
					.accessibilityLabel("Server address")
					.font(.lhProse).foregroundStyle(look.foreground).tint(look.foreground)
					.multilineTextAlignment(.leading)
					.keyboardType(.URL)
					.textContentType(.URL)
					.textInputAutocapitalization(.never)
					.autocorrectionDisabled()
					.submitLabel(.go)
					.focused($typing)
					.onSubmit(connect)
					.padding(.horizontal, 12)
					.frame(minHeight: 44)
					.background(look.background, in: .rect(cornerRadius: 8))
					.overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(typing ? look.muted : look.border) }
					.background { if typing { RoundedRectangle(cornerRadius: 11).fill(look.muted.opacity(0.35)).padding(-3) } }
					.contentShape(.rect)
					.onTapGesture { typing = true }
					.padding(.top, 6)
				Button(action: connect) {
					if checking { ProgressView().tint(look.background) } else { Text("Connect") }
				}
				.buttonStyle(LookButton(look: look, primary: true))
				.disabled(checking || isEmpty)
				.padding(.top, 20)
			}
			.lookCard(look)
		}
		.onAppear { input = model.input }
	}

	private func connect() {
		guard !checking, !isEmpty else { return }
		problem = nil
		typing = false
		checking = true
		Task {
			defer { checking = false }
			do {
				let server = try ServerAddress(input)
				try await server.check()
				model.save(server)
			} catch {
				problem = error.localizedDescription
			}
		}
	}
}

extension ServerAddress {
	/// Only a LearnHarness sign-in service answers here like this.
	func check() async throws {
		let request = URLRequest(url: url("/auth/health"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
		let session = URLSession(configuration: .ephemeral)
		defer { session.finishTasksAndInvalidate() }
		let data: Data, response: URLResponse
		do { (data, response) = try await session.data(for: request) }
		catch { throw Problem(connectionHelp(error)) }
		guard (response as? HTTPURLResponse)?.statusCode == 200, contains(response.url),
		      (try? JSONDecoder().decode([String: Bool].self, from: data))?["ok"] == true
		else { throw Problem("No LearnHarness server answers at this address.") }
	}
}

func connectionHelp(_ error: Error) -> String {
	"\(error.localizedDescription)\n\nCheck that this iPhone is on the right network or VPN, and that Settings > Apps > LearnHarness allows Local Network."
}
