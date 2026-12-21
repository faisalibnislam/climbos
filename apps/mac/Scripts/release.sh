#!/bin/zsh
# Makes a release: archive, Developer ID signature, notarized and stapled DMG, signed update feed.
#   Scripts/release.sh             builds everything into release/<version>-<build>; nothing leaves this Mac except
#                                  the notarization upload to Apple.
#   Scripts/release.sh --publish   uploads that folder to updates.climbos.app. Every installed copy then updates.
#                                  Ask the owner first, every time.
# The notes come from the version's section in CHANGELOG.md. The update key is in the login keychain (account climbos).
set -euo pipefail
cd "$(dirname "$0")/.."
value() { awk -v k="$1" '$1 == k { print $3 }' Config/Version.xcconfig; }
VERSION=$(value MARKETING_VERSION) BUILD=$(value CURRENT_PROJECT_VERSION)
OUT="$PWD/release/$VERSION-$BUILD" NAME="climbOS-$VERSION-$BUILD.dmg"
HOST=https://updates.climbos.app BUCKET=climbos-updates
DMG="$OUT/$NAME"
step() { print -P "%B$1%b"; }
fail() { print -u2 "error: $1"; exit 1; }

if [[ "${1:-}" == --publish ]]; then
    [[ -f "$DMG" && -f "$OUT/appcast.xml" ]] || fail "Run Scripts/release.sh first."
    live=$(curl -fsS "$HOST/appcast.xml" | sed -n 's/.*<sparkle:version>\([0-9]*\)<.*/\1/p' | sort -n | tail -1)
    (( BUILD > live )) || fail "Build $BUILD isn't newer than the live build $live."
    xcrun stapler validate -q "$DMG" || fail "The DMG isn't notarized."
    put() { (cd ../.. && npx --no-install wrangler r2 object put "$BUCKET/$1" --file "$2" --content-type "$3" --cache-control "$4" --remote); }
    step "Uploading $NAME"
    put "$NAME" "$DMG" application/octet-stream "public, max-age=31536000, immutable"
    size=$(curl -fsSI "$HOST/$NAME" | tr -d '\r' | awk 'tolower($1) == "content-length:" { print $2 }')
    [[ "$size" == $(stat -f %z "$DMG") ]] || fail "The uploaded DMG has the wrong size ($size). The feed wasn't changed."
    step "Updating the feed"
    put appcast.xml "$OUT/appcast.xml" "application/xml; charset=utf-8" "public, max-age=60"
    step "climbOS $VERSION is live"
    exit
fi

notes=$(awk -v v="## $VERSION" 'index($0, v) == 1 { on = 1; next } /^## / { on = 0 } on && /^- /' CHANGELOG.md)
[[ -n "$notes" ]] || fail "CHANGELOG.md has no notes for $VERSION."
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
DERIVED="$HOME/Library/Developer/Xcode/DerivedData/climbOS-release"
KEY=(-allowProvisioningUpdates -authenticationKeyPath "$HOME/.appstoreconnect/private_keys/AuthKey_HS88CK5RQF.p8" -authenticationKeyID HS88CK5RQF -authenticationKeyIssuerID 9479ebb4-e44a-45b4-bfef-e625408057ae)
mkdir -p "$OUT"

step "Checking everything"
(cd ../.. && pnpm check) > "$OUT/check.log" 2>&1 || { tail -40 "$OUT/check.log"; fail "pnpm check failed. See $OUT/check.log"; }

step "Building climbOS $VERSION ($BUILD)"
xcodegen generate -q
xcodebuild archive -project climbOS.xcodeproj -scheme climbOS -destination 'generic/platform=macOS' -derivedDataPath "$DERIVED" \
    -archivePath "$TMP/climbOS.xcarchive" $KEY > "$OUT/build.log" 2>&1 || { grep -E 'error:' "$OUT/build.log"; fail "The build failed. See $OUT/build.log"; }
# The helper holds a browser with bundles that name no platform, which the export refuses. It waits outside.
mv "$TMP/climbOS.xcarchive/Products/Applications/climbOS.app/Contents/Resources/player" "$TMP/player"
xcodebuild -exportArchive -archivePath "$TMP/climbOS.xcarchive" -exportPath "$TMP/export" -exportOptionsPlist Config/ExportOptions.plist $KEY >> "$OUT/build.log" 2>&1 \
    || { tail -20 "$OUT/build.log"; fail "The export failed."; }
APP="$TMP/export/climbOS.app"
DEVELOPER="Developer ID Application: Abu Mohammad Faisal (7K32QQ2FX8)"

step "Signing the test helper"
# Everything in the helper gets our signature, then the app is sealed again around it.
mv "$TMP/player" "$APP/Contents/Resources/player"
Scripts/sign-player.sh "$APP/Contents/Resources/player" "$DEVELOPER" --timestamp
codesign --force --sign "$DEVELOPER" --options runtime --timestamp --preserve-metadata=identifier,entitlements "$APP"

step "Checking the app"
codesign --verify --deep --strict "$APP"
# Captured first: "grep -q" on a pipe ends codesign early, and pipefail then reports a failure.
find "$APP" -type f -print0 | while IFS= read -r -d '' f; do
    kind=$(file -b "$f"); [[ "$kind" == *Mach-O* ]] || continue
    archs=$(lipo -archs "$f"); [[ "$archs" == arm64* && "$archs" != *x86_64* ]] || fail "$f contains Intel code."
    signature=$(codesign -dvv "$f" 2>&1); [[ "$signature" == *"$DEVELOPER"* ]] || fail "$f isn't signed with Developer ID."
    [[ "$signature" == *"Timestamp="* ]] || fail "$f has no signing timestamp."
    entitlements=$(codesign -d --entitlements - --xml "$f" 2>/dev/null || true); [[ "$entitlements" != *get-task-allow* ]] || fail "$f can be debugged (get-task-allow)."
done
player="$APP/Contents/Resources/player"
works=$(env -i HOME="$HOME" TMPDIR="$TMPDIR" PATH=/usr/bin:/bin CLIMBOS_HELPER=1 PLAYWRIGHT_BROWSERS_PATH="$player/browsers" "$player/node" "$player/helper.mjs" --check) || fail "The test helper doesn't work."
print "Test helper: $works"

step "Notarizing the app"
ditto -c -k --keepParent "$APP" "$TMP/app.zip"
xcrun notarytool submit "$TMP/app.zip" --keychain-profile airly-notary --wait | tee "$TMP/notary.txt" | tail -2
grep -q "status: Accepted" "$TMP/notary.txt" || fail "Apple rejected the app."
xcrun stapler staple -q "$APP"

step "Making the disk image"
tiffutil -cathidpicheck dmg/background.png "dmg/background@2x.png" -out "$TMP/background.tiff" 2>/dev/null
rm -f "$DMG"
PYTHONPATH="$PWD/vendor/dmgbuild" PYTHONDONTWRITEBYTECODE=1 python3 -s -m dmgbuild -s dmg/settings.py -D app="$APP" -D background="$TMP/background.tiff" \
    -D icon="$APP/Contents/Resources/AppIcon.icns" climbOS "$DMG" > /dev/null
codesign --sign "$DEVELOPER" --timestamp "$DMG"
xcrun notarytool submit "$DMG" --keychain-profile airly-notary --wait | tee "$TMP/notary.txt" | tail -2
grep -q "status: Accepted" "$TMP/notary.txt" || fail "Apple rejected the disk image."
xcrun stapler staple -q "$DMG"
spctl --assess --type open --context context:primary-signature "$DMG"

step "Writing the update feed"
SIGN=$(find "$DERIVED/SourcePackages/artifacts" -path '*/bin/sign_update' -not -path '*old_dsa*' | head -1)
signature=$("$SIGN" --account climbos "$DMG")   # sparkle:edSignature="…" length="…"
"$SIGN" --account climbos --verify "$DMG" "$(sed 's/.*edSignature="\([^"]*\)".*/\1/' <<< "$signature")" || fail "The update signature doesn't check out."
items=$(sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/^- \(.*\)/<li>\1<\/li>/' <<< "$notes")
cat > "$OUT/appcast.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>climbOS</title>
    <link>$HOST/appcast.xml</link>
    <description>climbOS for Mac updates</description>
    <language>en</language>
    <item>
      <title>Version $VERSION</title>
      <pubDate>$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S +0000')</pubDate>
      <sparkle:version>$BUILD</sparkle:version>
      <sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion>
      <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>
      <description><![CDATA[
<ul>
$items
</ul>
      ]]></description>
      <enclosure url="$HOST/$NAME" type="application/octet-stream" $signature/>
    </item>
  </channel>
</rss>
XML
xmllint --noout "$OUT/appcast.xml"
rm -rf "$OUT/climbOS.app"; ditto "$APP" "$OUT/climbOS.app"
step "Ready: $DMG ($(du -h "$DMG" | cut -f1 | tr -d ' ')). Nothing was published."
