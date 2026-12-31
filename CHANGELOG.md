# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [1.4.0](https://github.com/kens0801667/tutorxyz/compare/v1.3.1...v1.4.0) (2026-12-31)


### Features

* **audio:** fix iPadOS audio freezes and add in-app debug log upload ([3898924](https://github.com/kens0801667/tutorxyz/commit/38989242d1db1321ce3945eb1461d6fb38b8cf0e))
* **brand,speech:** align homepage branding with YouTube assets and add speech gateway ([62c7a1d](https://github.com/kens0801667/tutorxyz/commit/62c7a1d20a9132f688e698f4e629f8f9b1a3d6cb))
* **onboarding:** unify landing CTA with optional Google sync and graceful fallback ([e5f95a0](https://github.com/kens0801667/tutorxyz/commit/e5f95a08439356055ff57db3245e9a8d14a709ef))


### Bug Fixes

* **e2e:** harden Chrome CDP startup and diagnostics for CI stability ([b82c67f](https://github.com/kens0801667/tutorxyz/commit/b82c67f8b590733b0fefbadc62f99930496a8f09))
* **speaking:** prevent target-word spoiler in heard feedback and add dual checkpoints ([92b0d0b](https://github.com/kens0801667/tutorxyz/commit/92b0d0b1ba460d2f0bff41351573ab0495e04878))

## [1.3.1](https://github.com/kens0801667/tutorxyz/compare/v1.3.0...v1.3.1) (2026-12-29)


### Bug Fixes

* **analytics:** prevent dev/E2E pollution and refine GA4 SPA tracking ([8ab74a7](https://github.com/kens0801667/tutorxyz/commit/8ab74a7ae2bb1dd2a976922c305ab8c5aaf2964b))

## [1.3.0](https://github.com/kens0801667/tutorxyz/compare/v1.2.0...v1.3.0) (2026-12-29)


### Features

* add GA4 visitor background and learning funnel analytics ([810db87](https://github.com/kens0801667/tutorxyz/commit/810db8735322fc355c6ac61bd80fe17843d5a4f8))
* auto-select Gemini models, improve live English spelling test, auto versioning, and UX optimizations ([acbdf57](https://github.com/kens0801667/tutorxyz/commit/acbdf57e2bcc8734e1b523b4763c8610425c1448))
* enforce full spelling verification in Live speaking and surface clear API quota UX ([61a8dfb](https://github.com/kens0801667/tutorxyz/commit/61a8dfb0f44107060f07d01a8e0e8bd3f2dd7350))
* **live:** replace LLM self-grading with blind-live deterministic grader ([6387273](https://github.com/kens0801667/tutorxyz/commit/63872736e96f3ceeb7bf74d3281ed1492090e6e6))
* make Google auth optional, add API LED, voice selector, and unified TTS ([f0d45d7](https://github.com/kens0801667/tutorxyz/commit/f0d45d775aecafe0df8916cfe1cc788093ab8f28))
* **ui:** redesign web app with Warm Tactile EdTech system for kids and parents ([3230f4e](https://github.com/kens0801667/tutorxyz/commit/3230f4e9fb77afbd576c7b35cf5115cebd94d693))
* **ui:** streamline landing and settings, add dedicated info guide page ([732d55c](https://github.com/kens0801667/tutorxyz/commit/732d55cc961a0ffce4b7c51b25ee46aa81d84e02))


### Bug Fixes

* eliminate flashcard audio pop, guard live test completion, cue in native language only, and remove English UI option ([ed52939](https://github.com/kens0801667/tutorxyz/commit/ed529398b2ec811adbe4a51bf9ff360076db83d7))
* enforce LCS letter-coverage spelling guardrail and fast fallback ordering ([748e0aa](https://github.com/kens0801667/tutorxyz/commit/748e0aa387cd7b57bce2c47612a63c797541a4fb))
* exclude image models from auto selection and harden standard model fallback ([399cea7](https://github.com/kens0801667/tutorxyz/commit/399cea747a75556f061561b1cb2b6dec2322c1e3))
* exclude image models from auto selection and prevent vocabulary generation hangs ([97314db](https://github.com/kens0801667/tutorxyz/commit/97314dbc1c2d3076cebf5b1b427988dfe40c5608))
* harden Gemini Live multi-language flow, OAuth feedback, legal pages, and UI/UX edge cases ([9968210](https://github.com/kens0801667/tutorxyz/commit/99682100f715471fcf06cdc1225ed3c240b1499a))
* **i18n:** localize login preview card meaning across all 7 languages ([d581dd4](https://github.com/kens0801667/tutorxyz/commit/d581dd44dc175db266fd92c916ead01486c59a85))
* improve calendar 403 error handling, Gemini live prompt, and settings form UX ([e1ae753](https://github.com/kens0801667/tutorxyz/commit/e1ae75375a2dd9f2374da8d2aa5ef43c798d664b))
* **live:** enforce complete spelling anti-leak guardrails and prevent closing audio cutoff ([5dad00c](https://github.com/kens0801667/tutorxyz/commit/5dad00cc7c6c995c559bc6f8e5da4f9d4d1114b5))
* prefer response.text for thinking models and add quota/API key error alerts ([c16d52c](https://github.com/kens0801667/tutorxyz/commit/c16d52c0c2893b2161357e3685a729e5f9811d1b))
* resolve Gemini Live microphone input not being heard during speaking tests ([9d9b6f6](https://github.com/kens0801667/tutorxyz/commit/9d9b6f6265056364a91c9d5f30f1837db55aaa50))
* synchronize Gemini Live speaking progress with just-in-time single-word dispatch ([90a6b77](https://github.com/kens0801667/tutorxyz/commit/90a6b7753fbdd205944ea1ef74235d644f555455))

## [1.2.0](https://github.com/kens0801667/tutorxyz/compare/v1.1.0...v1.2.0) (2026-04-02)


### Features

* add Gemini model selection and live model configuration to settings UI ([ade5c8c](https://github.com/kens0801667/tutorxyz/commit/ade5c8cf1c436a6304f1ce7e3218c9d1622d6672))
* add persistent volume control setting to app configuration and audio playback ([7fed107](https://github.com/kens0801667/tutorxyz/commit/7fed107c9d81a75227a697b2b806ac5fe0dca154))

## 1.1.0 (2026-04-02)


### Features

* Add custom vocabulary list history ([954a22a](https://github.com/kens0801667/tutorxyz/commit/954a22aba5c68cb8f9184dba06271196d251f2c6))
* add favicon feature and update package-lock ([a83613d](https://github.com/kens0801667/tutorxyz/commit/a83613d4c7d9ff735aa0d20c7554b72eb9c004f2))
* add Google RISC security event receiver (Cloud Function) ([348c94d](https://github.com/kens0801667/tutorxyz/commit/348c94df3ad4c160de768d0a804540a8656b4bf4))
* add RISC registration script for easy API-based configuration ([27ec5aa](https://github.com/kens0801667/tutorxyz/commit/27ec5aa569738a5c7dff9cdca142da9f560fda45))
* Add terms and privacy policy pages. ([946456d](https://github.com/kens0801667/tutorxyz/commit/946456d6ee966eca66755085b3e64de0badcbe56))
* add verification mode to RISC registration script ([2474bd0](https://github.com/kens0801667/tutorxyz/commit/2474bd02f25a5389f5b3a0cc217b1ce82a0fa1bd))
* enable include_granted_scopes for incremental authorization ([1d55253](https://github.com/kens0801667/tutorxyz/commit/1d552533928cccf29fc1dfbee25a339951d5baa0))
* enhance homepage with detailed info and legal links for OAuth verification ([6b715ac](https://github.com/kens0801667/tutorxyz/commit/6b715ac7e9db9a94abf85a22b417f5f69f5ad552))
* explicitly request RISC event types during registration ([07b6191](https://github.com/kens0801667/tutorxyz/commit/07b6191a2b9c8869f9a328774fbbf07efbdbfedf))
* implement OAuth best practices (401 handling, scope verification, incremental auth) ([4ada768](https://github.com/kens0801667/tutorxyz/commit/4ada768d4c6e8f89256e1b23ec1888e7c7f944d9))
* Improve header responsiveness and sizing ([01e7c9b](https://github.com/kens0801667/tutorxyz/commit/01e7c9bf6880dfe7eeda4b3c7469e00208b50f4d))
* Initialize AI Vocabulary Tutor app ([6509c87](https://github.com/kens0801667/tutorxyz/commit/6509c87c44008695ff55e838947255a39446b9a6))
* Integrate API key management and login ([6343d5c](https://github.com/kens0801667/tutorxyz/commit/6343d5c313291030cbb350ea688f706c7b68b686))
* Integrate Google OAuth and Calendar API ([fde032c](https://github.com/kens0801667/tutorxyz/commit/fde032cc37af94b81467f978de79a725bac2af3d))
* Remove teacher style from state and generation ([349ac60](https://github.com/kens0801667/tutorxyz/commit/349ac6062f4af55dcd22be12587fc9b04bcca6d0))
* **setup:** Add persistent settings and topic generation ([e1808e2](https://github.com/kens0801667/tutorxyz/commit/e1808e2cef7c52372e683a5b48f4c36241ec7773))
* **setup:** Improve localStorage initialization and saving ([2d95327](https://github.com/kens0801667/tutorxyz/commit/2d95327390fd984eebf9f2441c4a2b01364495c2))
* Track and report session duration in calendar events ([01e592d](https://github.com/kens0801667/tutorxyz/commit/01e592df765549c840f60ef189de5a393eb698ca))
* Update app name and improve setup screen ([15c4ac1](https://github.com/kens0801667/tutorxyz/commit/15c4ac1bae6a38ba3029e51cc1df3ab701ec9264))
* Update default calendar name ([2cf7044](https://github.com/kens0801667/tutorxyz/commit/2cf7044486c29db6915836fc237b6fba42f3432b))


### Bug Fixes

* add risc.verify scope for testing endpoint ([9b7660e](https://github.com/kens0801667/tutorxyz/commit/9b7660e6a13f274d4be631c20776804d86d06a40))
* add start script for Cloud Run compatibility ([6ecef82](https://github.com/kens0801667/tutorxyz/commit/6ecef829533d6398ca89835689fcff7c6f7643fc))
* correct delivery payload field in RISC registration script ([7919196](https://github.com/kens0801667/tutorxyz/commit/79191969f437644f7d0cede61d7c7e2fc3039463))
* update RISC registration script with explicit scopes ([f0980a6](https://github.com/kens0801667/tutorxyz/commit/f0980a696a2bc5411a0a1796bbaa1ac8a73046fa))
* use rawBody for robust RISC JWT parsing in Cloud Run/Functions ([4fc4c52](https://github.com/kens0801667/tutorxyz/commit/4fc4c52690a1ca0df15f70f466c638373de3be26))

## 1.0.0 (2026-04-01)


### Features

* Add custom vocabulary list history ([954a22a](https://github.com/kens0801667/tutorxyz/commit/954a22aba5c68cb8f9184dba06271196d251f2c6))
* add Google RISC security event receiver (Cloud Function) ([348c94d](https://github.com/kens0801667/tutorxyz/commit/348c94df3ad4c160de768d0a804540a8656b4bf4))
* add RISC registration script for easy API-based configuration ([27ec5aa](https://github.com/kens0801667/tutorxyz/commit/27ec5aa569738a5c7dff9cdca142da9f560fda45))
* Add terms and privacy policy pages. ([946456d](https://github.com/kens0801667/tutorxyz/commit/946456d6ee966eca66755085b3e64de0badcbe56))
* add verification mode to RISC registration script ([2474bd0](https://github.com/kens0801667/tutorxyz/commit/2474bd02f25a5389f5b3a0cc217b1ce82a0fa1bd))
* enable include_granted_scopes for incremental authorization ([1d55253](https://github.com/kens0801667/tutorxyz/commit/1d552533928cccf29fc1dfbee25a339951d5baa0))
* enhance homepage with detailed info and legal links for OAuth verification ([6b715ac](https://github.com/kens0801667/tutorxyz/commit/6b715ac7e9db9a94abf85a22b417f5f69f5ad552))
* explicitly request RISC event types during registration ([07b6191](https://github.com/kens0801667/tutorxyz/commit/07b6191a2b9c8869f9a328774fbbf07efbdbfedf))
* implement OAuth best practices (401 handling, scope verification, incremental auth) ([4ada768](https://github.com/kens0801667/tutorxyz/commit/4ada768d4c6e8f89256e1b23ec1888e7c7f944d9))
* Improve header responsiveness and sizing ([01e7c9b](https://github.com/kens0801667/tutorxyz/commit/01e7c9bf6880dfe7eeda4b3c7469e00208b50f4d))
* Initialize AI Vocabulary Tutor app ([6509c87](https://github.com/kens0801667/tutorxyz/commit/6509c87c44008695ff55e838947255a39446b9a6))
* Integrate API key management and login ([6343d5c](https://github.com/kens0801667/tutorxyz/commit/6343d5c313291030cbb350ea688f706c7b68b686))
* Integrate Google OAuth and Calendar API ([fde032c](https://github.com/kens0801667/tutorxyz/commit/fde032cc37af94b81467f978de79a725bac2af3d))
* integrate sentry for api anomaly monitoring ([f66ac11](https://github.com/kens0801667/tutorxyz/commit/f66ac11acc121d46f23442a56607173345eceebd))
* integrate Sentry for error tracking and add centralized API error logging across services ([e6d0197](https://github.com/kens0801667/tutorxyz/commit/e6d0197b159ede5c3e155a513b79efda207924d7))
* integrate sentry release monitoring and automatic versioning ([417f604](https://github.com/kens0801667/tutorxyz/commit/417f604f8c4d9ea747674511dca480621cd9e44a))
* Remove teacher style from state and generation ([349ac60](https://github.com/kens0801667/tutorxyz/commit/349ac6062f4af55dcd22be12587fc9b04bcca6d0))
* restore Traditional Chinese prompts and fix calendar service exports ([f2d2acb](https://github.com/kens0801667/tutorxyz/commit/f2d2acb6317c9ba6c597cf3be7c52ad2dc0f65fe))
* **setup:** Add persistent settings and topic generation ([e1808e2](https://github.com/kens0801667/tutorxyz/commit/e1808e2cef7c52372e683a5b48f4c36241ec7773))
* **setup:** Improve localStorage initialization and saving ([2d95327](https://github.com/kens0801667/tutorxyz/commit/2d95327390fd984eebf9f2441c4a2b01364495c2))
* Track and report session duration in calendar events ([01e592d](https://github.com/kens0801667/tutorxyz/commit/01e592df765549c840f60ef189de5a393eb698ca))
* Update app name and improve setup screen ([15c4ac1](https://github.com/kens0801667/tutorxyz/commit/15c4ac1bae6a38ba3029e51cc1df3ab701ec9264))
* Update default calendar name ([2cf7044](https://github.com/kens0801667/tutorxyz/commit/2cf7044486c29db6915836fc237b6fba42f3432b))


### Bug Fixes

* add risc.verify scope for testing endpoint ([9b7660e](https://github.com/kens0801667/tutorxyz/commit/9b7660e6a13f274d4be631c20776804d86d06a40))
* add start script for Cloud Run compatibility ([6ecef82](https://github.com/kens0801667/tutorxyz/commit/6ecef829533d6398ca89835689fcff7c6f7643fc))
* correct delivery payload field in RISC registration script ([7919196](https://github.com/kens0801667/tutorxyz/commit/79191969f437644f7d0cede61d7c7e2fc3039463))
* update RISC registration script with explicit scopes ([f0980a6](https://github.com/kens0801667/tutorxyz/commit/f0980a696a2bc5411a0a1796bbaa1ac8a73046fa))
* use rawBody for robust RISC JWT parsing in Cloud Run/Functions ([4fc4c52](https://github.com/kens0801667/tutorxyz/commit/4fc4c52690a1ca0df15f70f466c638373de3be26))
