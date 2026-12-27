# climbOS for Mac

The Mac app for climbOS admins. Its window shows the same web app as climbos.app, so there is one set of screens to maintain. The Mac adds what a browser can't do:

- tests that run on this Mac, also of websites on `localhost` or the local network
- signing in to a website once, with the sign-in kept in this Mac's keychain
- ChatGPT and Claude Desktop starting tests and playing the visitors
- the words of films and recordings, and the tempo and key of music, written down here instead of by a paid service
- report PDFs made on the Mac
- menus, shortcuts, a notice when a test is done, and automatic updates

Needs macOS 26 on Apple silicon and a climbOS admin account.

## Build and test

Node 24 and the repository's packages must be installed (`pnpm install` in the root).

    xcodegen generate
    Scripts/xc.sh build
    Scripts/xc.sh test        # in an invisible host

The first build packs the test helper, which takes a minute. Later builds reuse it until the runner or the engine changes.

A development build can use a server on this Mac:

    open --env CLIMBOS_SERVER=http://localhost:3107 -n path/to/climbOS.app
    Scripts/drive.py js 'return document.title'

`Scripts/drive.py` runs scripts in the page, saves pictures and calls the chat tools. It only works with a development build on a local server.

## Release

    Scripts/release.sh            # signed, notarized DMG and update feed in release/<version>-<build>
    Scripts/release.sh --publish  # uploads them to updates.climbos.app; installed copies then update themselves

The version and build number are in `Config/Version.xcconfig`, the notes in `CHANGELOG.md`.

## Limits

- It needs the internet: the screens, accounts and reports are on climbos.app.
- Simulated visitors find problems. They don't predict sales, and they don't replace tests with real people.
- Pages are tested in Safari's engine only. Websites that block automated visits can't be tested.
