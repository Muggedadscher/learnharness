import SwiftUI

struct ConnectView: View {
	let model: AppModel
	@State private var input = ""
	@State private var problem: String?
	@State private var checking = false

	var body: some View {
		NavigationStack {
			Form {
				Section {
					TextField("learn.example.org", text: $input)
						.keyboardType(.URL)
						.textContentType(.URL)
						.textInputAutocapitalization(.never)
						.autocorrectionDisabled()
						.submitLabel(.go)
						.onSubmit(connect)
				} header: {
					Text("Adresse deines Servers")
				} footer: {
					if let problem { Text(problem).foregroundStyle(.red) }
				}
				Button(action: connect) {
					HStack {
						Text("Verbinden")
						if checking { Spacer(); ProgressView() }
					}
				}
				.disabled(checking || input.trimmingCharacters(in: .whitespaces).isEmpty)
			}
			.navigationTitle("LearnHarness")
		}
		.onAppear { input = model.input }
	}

	private func connect() {
		guard !checking else { return }
		problem = nil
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
		else { throw Problem("Unter dieser Adresse antwortet kein LearnHarness-Server.") }
	}
}

func connectionHelp(_ error: Error) -> String {
	"\(error.localizedDescription)\n\nPrüfe, ob dein iPhone mit dem richtigen Netz oder VPN verbunden ist und ob LearnHarness in den Einstellungen unter „Lokales Netzwerk“ erlaubt ist."
}
