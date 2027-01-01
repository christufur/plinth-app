cask "plinth" do
  arch arm: "aarch64", intel: "x64"

  version "0.2.0"
  sha256 arm:   "0000000000000000000000000000000000000000000000000000000000000000",
         intel: "0000000000000000000000000000000000000000000000000000000000000000"

  # OWNER/REPO: placeholder for the new repository, here and in homepage
  url "https://github.com/OWNER/REPO/releases/download/v#{version}/plinth_#{version}_#{arch}.dmg"
  name "Plinth"
  desc "Music player for your Apple Music library and local files"
  homepage "https://github.com/OWNER/REPO"

  depends_on :macos

  app "plinth.app"

  zap trash: [
    "~/Library/Application Support/com.cmeraz.plinth",
    "~/Library/Caches/com.cmeraz.plinth",
    "~/Library/Preferences/com.cmeraz.plinth.plist",
    "~/Library/Saved Application State/com.cmeraz.plinth.savedState",
    "~/Library/WebKit/com.cmeraz.plinth",
  ]

  caveats <<~EOS
    Plinth is not notarized by Apple, so macOS blocks the first start.
    To approve it:
      1. Open Plinth. macOS shows a warning. Close the warning.
      2. Open System Settings, then Privacy & Security.
      3. Scroll to Security and choose Open Anyway.
  EOS
end
