# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [1.1.6](https://github.com/appium/appium-ios/compare/@appium/detox-xcuitest-plugin@1.1.5...@appium/detox-xcuitest-plugin@1.1.6) (2026-12-28)

### Miscellaneous Chores

* **detox-plugin:** update dependency lru-cache to v11.6.6 ([#370](https://github.com/appium/appium-ios/issues/370)) ([df338de](https://github.com/appium/appium-ios/commit/df338dea32d96f4ca0bc6b9443275bda260337d9))


## [1.1.5](https://github.com/appium/appium-ios/compare/@appium/detox-xcuitest-plugin@1.1.4...@appium/detox-xcuitest-plugin@1.1.5) (2026-12-28)

### Bug Fixes

* **detox-plugin:** keep the per-element size limit within the total one ([#376](https://github.com/appium/appium-ios/issues/376)) ([bafcb61](https://github.com/appium/appium-ios/commit/bafcb612b4e051825c68123d72c3f4d71fb4120b))


## [1.1.4](https://github.com/appium/appium-ios/compare/@appium/detox-xcuitest-plugin@1.1.3...@appium/detox-xcuitest-plugin@1.1.4) (2026-12-28)

### Miscellaneous Chores

* **detox-plugin:** update dependency ws to v8.23.4 ([#369](https://github.com/appium/appium-ios/issues/369)) ([978d0e3](https://github.com/appium/appium-ios/commit/978d0e364d78d1b755680ecec388819edf499107))


## [1.1.3](https://github.com/appium/appium-ios/compare/@appium/detox-xcuitest-plugin@1.1.2...@appium/detox-xcuitest-plugin@1.1.3) (2026-12-26)

### Miscellaneous Chores

* **detox-plugin:** add missing license ([#359](https://github.com/appium/appium-ios/issues/359)) ([b5b992d](https://github.com/appium/appium-ios/commit/b5b992d585e98ed92ac4471f5d42d883a01db0c5))


## [1.1.2](https://github.com/appium/appium-ios/compare/@appium/detox-xcuitest-plugin@1.1.1...@appium/detox-xcuitest-plugin@1.1.2) (2026-12-23)

### Bug Fixes

* **detox-plugin:** do not pair look-alikes across scroll views, cut positions like the XML ([#347](https://github.com/appium/appium-ios/issues/347)) ([31833a6](https://github.com/appium/appium-ios/commit/31833a6de1e05455ecc0d880f51675e29daf9a74))


## [1.1.1](https://github.com/appium/appium-ios/compare/@appium/detox-xcuitest-plugin@1.1.0...@appium/detox-xcuitest-plugin@1.1.1) (2026-12-22)

### Bug Fixes

* **detox-plugin:** return only the element ids that can be resolved ([#348](https://github.com/appium/appium-ios/issues/348)) ([077259a](https://github.com/appium/appium-ios/commit/077259a7c279e02d694a324ccece2251c08982ec))


## 1.1.0 (2026-12-21)

### Features

* **detox-xcuitest-plugin:** add a plugin with a DETOX context for XCUITest simulator sessions ([#286](https://github.com/appium/appium-ios/issues/286)) ([0f44ed0](https://github.com/appium/appium-ios/commit/0f44ed005fab9021735aea70b384e1b24c7a96cc))
* **detox-xcuitest-plugin:** add element gestures to the DETOX context ([#311](https://github.com/appium/appium-ios/issues/311)) ([61d6cf7](https://github.com/appium/appium-ios/commit/61d6cf74a3b36cca187186b0816cefca98792a6d))
* **detox-xcuitest-plugin:** add the -detox predicate locator ([#341](https://github.com/appium/appium-ios/issues/341)) ([c1e28cf](https://github.com/appium/appium-ios/commit/c1e28cf38bec9a6b58fac176621a7c0aff6ecc78))
* **detox-xcuitest-plugin:** add the remaining element gestures to the DETOX context ([#318](https://github.com/appium/appium-ios/issues/318)) ([21d8c29](https://github.com/appium/appium-ios/commit/21d8c293da592773f956664b23d52a98e87e9875))
* **detox-xcuitest-plugin:** add the xpath locator to the DETOX context ([#334](https://github.com/appium/appium-ios/issues/334)) ([abcf9e4](https://github.com/appium/appium-ios/commit/abcf9e4f7335fbcf77a595ec567523f3d10a4e43))
* **detox-xcuitest-plugin:** find elements inside an element in the DETOX context ([#323](https://github.com/appium/appium-ios/issues/323)) ([c0d1361](https://github.com/appium/appium-ios/commit/c0d1361cb50955508c7123e3616d60986d8886cf))
* **detox-xcuitest-plugin:** map element commands to Detox in the DETOX context ([#300](https://github.com/appium/appium-ios/issues/300)) ([ddb21b9](https://github.com/appium/appium-ios/commit/ddb21b96f666bf707f6559dcc97faa56308f2375))
* **detox-xcuitest-plugin:** map element rect, tag name, property and switch state in the DETOX context ([#321](https://github.com/appium/appium-ios/issues/321)) ([607e9a5](https://github.com/appium/appium-ios/commit/607e9a5264d6160808dc53780f4aece5108d2b15))
* **detox-xcuitest-plugin:** release the package ([#344](https://github.com/appium/appium-ios/issues/344)) ([6db1d60](https://github.com/appium/appium-ios/commit/6db1d607979cdfd0f94a385ab65bb46aca44e2f1))
* **detox-xcuitest-plugin:** resolve DETOX elements in W3C Actions to viewport coordinates ([#332](https://github.com/appium/appium-ios/issues/332)) ([5273d13](https://github.com/appium/appium-ios/commit/5273d13ed6cdc15d9a0a65305582a94c96985e2c))
* **detox-xcuitest-plugin:** take element screenshots in the DETOX context ([#328](https://github.com/appium/appium-ios/issues/328)) ([397bb58](https://github.com/appium/appium-ios/commit/397bb58de7dce62fb36826df066cb80cd1c243e9))

### Bug Fixes

* **detox-xcuitest-plugin:** bound the memory of the element ids ([#339](https://github.com/appium/appium-ios/issues/339)) ([b1187d9](https://github.com/appium/appium-ios/commit/b1187d9fa527145e2877b69884feaf692bcf3c96))
* **detox-xcuitest-plugin:** warn instead of failing when a find exceeds the element cache ([#342](https://github.com/appium/appium-ios/issues/342)) ([d02eb68](https://github.com/appium/appium-ios/commit/d02eb6851c1a7747468ed535aae81e2ea705c060))

### Code Refactoring

* **detox-xcuitest-plugin:** group the root modules into session, launch and elements domains ([#338](https://github.com/appium/appium-ios/issues/338)) ([b8d309a](https://github.com/appium/appium-ios/commit/b8d309ae2b83890f5fdf5f8bdf3922704432c925))
