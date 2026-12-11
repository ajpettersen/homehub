# Wall screen wake word: third-party files

These files let the wall screen listen for its wake name on the tablet itself.
They are served from HomeHub, never from a CDN.

- `sherpa-onnx-kws.js`, `sherpa-onnx-wasm-kws-main.js`, `sherpa-onnx-wasm-kws-main.wasm`:
  sherpa-onnx v2.0.4 (https://github.com/k2-fsa/sherpa-onnx, commit 4d40f91),
  keyword spotting compiled to WebAssembly with Emscripten 4.0.23
  (`build-wasm-simd-kws.sh`, `INITIAL_MEMORY` lowered from 512 MB to 64 MB).
  Apache License 2.0, see `LICENSE-sherpa-onnx.txt`. Includes ONNX Runtime (MIT).
- `sherpa-onnx-wasm-kws-main.data`: the keyword model
  `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` (int8 encoder,
  decoder and joiner, plus `tokens.txt`), Apache License 2.0.
- `worker.js`, `capture.js`: HomeHub's own.

The server splits a wake name into this model's pieces with the same model's
`bpe.model` (`artifacts/api-server/src/lib/wakeWordVocab.ts`). If the model
changes, regenerate that file too.
