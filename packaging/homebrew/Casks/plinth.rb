cask "plinth" do
  arch arm: "aarch64", intel: "x64"

  version "0.2.0"
  sha256 arm:   "0000000000000000000000000000000000000000000000000000000000000000",
         intel: "0000000000000000000000000000000000000000000000000000000000000000"

  url "https://github.com/christufur/plinth-app/releases/download/v#{version}/Plinth_#{version}_#{arch}.dmg"
  name "Plinth"
  desc "Music player for your Apple Music library and local files"
  homepage "https://github.com/christufur/plinth-app"

  depends_on :macos

  app "Plinth.app"

  zap trash: [
    "~/Library/Application Support/io.github.christufur.plinth",
    "~/Library/Caches/io.github.christufur.plinth",
    "~/Library/Preferences/io.github.christufur.plinth.plist",
    "~/Library/Saved Application State/io.github.christufur.plinth.savedState",
    "~/Library/WebKit/io.github.christufur.plinth",
  ]

  caveats <<~EOS
    Plinth is not notarized by Apple, so macOS blocks the first start.
    To approve it:
      1. Open Plinth. macOS shows a warning. Close the warning.
      2. Open System Settings, then Privacy & Security.
      3. Scroll to Security and choose Open Anyway.
  EOS
end
