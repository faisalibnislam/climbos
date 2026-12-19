# climbOS

A Mac app that sends simulated visitors to a website and grades what happens. Claude plays each visitor: it sees screenshots, decides what to click, says what it thinks and leaves when it has had enough. climbOS also checks speed, accessibility, links, phone layout, search basics and security itself.

Needs macOS 26 on Apple silicon and an Anthropic API key, added in Settings. Anthropic bills your account.

## Build and test

    xcodegen generate
    Scripts/xc.sh build
    Scripts/xc.sh test            # app tests, in an invisible host
    Scripts/snapshots.sh          # pictures of every screen in build/snapshots
    cd Packages/ClimbOSKit && swift test

`CLIMBOS_REAL_SITE=https://example.com swift test --filter RealSiteTests` runs the technical checks on a real website. No test calls Claude: a local stand-in answers instead.

## Release

    Scripts/release.sh            # signed, notarized DMG and update feed in release/<version>-<build>
    Scripts/release.sh --publish  # uploads them to updates.climbos.app; installed copies then update themselves

The version and build number are in `Config/Version.xcconfig`, the notes in `CHANGELOG.md`.

## Limits

- Simulated visitors find problems. They don't predict sales, and they don't replace tests with real people.
- Pages run in Safari's engine only.
- Websites that block automated visits can't be tested.
