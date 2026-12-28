import QuickLook

/// A downloaded file in the system preview, which also shares and saves it.
/// Kinds without a preview go straight to the share sheet. The copy is
/// deleted when the screen closes.
@MainActor
final class FilePreview: NSObject, QLPreviewControllerDataSource, @preconcurrency QLPreviewControllerDelegate {
	private let file: URL
	init(file: URL) { self.file = file }

	func controller() -> UIViewController {
		if QLPreviewController.canPreview(file as NSURL) {
			let controller = QLPreviewController()
			controller.dataSource = self
			controller.delegate = self
			return controller
		}
		let controller = UIActivityViewController(activityItems: [file], applicationActivities: nil)
		controller.completionWithItemsHandler = { [self] _, _, _, _ in remove() }
		return controller
	}

	private func remove() { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }

	func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
	func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem { file as NSURL }
	func previewControllerDidDismiss(_ controller: QLPreviewController) { remove() }
}
