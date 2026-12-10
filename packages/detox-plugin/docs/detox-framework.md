# Detox framework

The prebuilt `Detox.framework` (MIT, see `vendor/LICENSE.detox`) is fetched from the pinned `detox` npm package (`config.detoxVersion`)
when the package is packed (repacked as a zip; extracting needs no external tools). The downloaded tarball must match `config.detoxIntegrity` (an npm `sha512-…` string; get it with `npm view detox@<version> dist.integrity`), so a version bump changes both values. In a source checkout, run `npm run fetch-framework`. It is extracted once into
the strongbox container of `appium-detox-xcuitest` (on macOS `~/Library/Application Support/appium-detox-xcuitest-nodejs/strongbox/framework/<version>`). Only the bundled framework can be used: a client-supplied path would let a session load arbitrary code into the app.
