# LearnHarness on iPhone

A small app around the phone layout of your own LearnHarness server
([docs/self-hosting-linux.md](../docs/self-hosting-linux.md)). The lessons, the
sign-in and the Files page come from the server; the app adds what a web page
cannot do on an iPhone:

- Study files open in the system preview, with sharing and "Save to Files".
- Share a file from another app and pick LearnHarness: it goes into the study
  folder, or into the folder that the Files page currently shows.
- The microphone for dictation (needs https on the server, like every browser).

It has no dependencies. Plain http works only with private addresses; anything
else needs https (`ServerAddress.swift` and the list in `Info.plist` match).

## Build

Xcode 26 or later. Put your own signing details into `ios/Local.xcconfig`
(see `Config.xcconfig`), then open `ios/LearnHarness.xcodeproj` and run, or:

```bash
xcodebuild -project ios/LearnHarness.xcodeproj -scheme LearnHarness \
  -destination 'platform=iOS Simulator,name=iPhone 17' test
```

For further devices, archive and upload to TestFlight. Every upload needs a new
build number:

```bash
xcodebuild -project ios/LearnHarness.xcodeproj -scheme LearnHarness \
  -destination 'generic/platform=iOS' -archivePath dist/LearnHarness.xcarchive \
  -allowProvisioningUpdates CURRENT_PROJECT_VERSION=$(date -u +%Y%m%d.%H%M) archive
```

Then **Distribute App > TestFlight Internal Only** in the Xcode Organizer.

The server address is asked for on first launch, unless `Local.xcconfig` names
it (`LH_SERVER`). It can be changed later under Settings > Apps > LearnHarness.
The app's own screens follow the theme last used on the iPhone (`Look.swift`).

`LearnHarness/Fonts` holds the fonts of `gateway/fonts` as plain TrueType files
in the weights needed here, because iOS loads no WOFF2 for apps. The licences
are the same (`gateway/fonts/README.md`).
