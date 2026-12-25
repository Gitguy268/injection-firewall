# Contributing

Thanks for helping. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately: see [SECURITY.md](SECURITY.md).

```sh
git clone https://github.com/Gitguy268/injection-firewall && cd injection-firewall
npm install
npm test        # downloads the model (about 70 MB) the first time
```

- `src/proxy.js` passes messages between client and server and decides what is scanned.
- `src/guard.js` cuts text into windows, scores them and removes the bad lines.
- `src/model.js` downloads the pinned model.

The model is trained in [browser-guard](https://github.com/Gitguy268/browser-guard/tree/main/injection_v2). `norm()` and `windows()` in `src/guard.js` must keep doing the same as in its `train.py`.

Set `INJECTION_FIREWALL_MODEL` to a folder to try another model. A bug fix or a new way to hide an attack should come with a test.
