# Homebrew cask
1. Replace `OWNER/REPO` (`grep -rn OWNER/REPO . --exclude-dir=node_modules`), then download both DMGs of a release.
2. Run `./fill-cask.sh plinth_X.Y.Z_aarch64.dmg plinth_X.Y.Z_x64.dmg` (test it with `--self-check`).
3. Copy `Casks/plinth.rb` to `Casks/` in `christufur/homebrew-tap`.
4. On a Mac, check with `brew audit --cask` and `brew install --cask christufur/tap/plinth`. Not done yet.
