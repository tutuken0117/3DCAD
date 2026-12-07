# 作業のきまり

- 最新版（公開版のもと）はブランチ `ccr-3080b45e-6xsddw`。会話ごとに作業ブランチは別に作られるので、
  作業を始める前に `git fetch origin ccr-3080b45e-6xsddw` をして、作業ブランチがそれと同じか（後ろにないか）を確かめる。
  後ろにあるときは、そのブランチの最新から始める（古い版を直さない）。
- 3D CAD アプリ（src/ など）を変えたら、そのたびにコミットして作業ブランチへ push する。
  公開版 https://tutuken0117.github.io/3DCAD/ を作り直す GitHub Pages（.github/workflows/pages.yml）は、
  `ccr-3080b45e-6xsddw` への push でしか動かない（作業ブランチからの公開は保護設定で止められる）。
  公開版に出すときは、本人に確かめてから同じコミットを `ccr-3080b45e-6xsddw` へも push する（早送りだけ。強制 push はしない）。
  push のあとは Pages の実行が成功したかを確かめる。
- 球場（scripts/stadium/）は組み立て・画像の確認のあと、見本モデル samples/models/mazda-stadium.3dcadz も一緒に更新する
  （手順は scripts/stadium/README.md と run_all.sh）。
- お客様の図面とそこから作ったモデル（倉庫・住宅など）は、リポジトリにも公開版にも入れない。
  チャットのファイルか、本人だけが見られるページで渡す。
- 説明やメッセージは日本語で。
