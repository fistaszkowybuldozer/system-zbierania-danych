# Browser scan-flow integration

Run from the repository root:

```sh
node artifacts/mobile-app/tests/scan-browser/run.mjs
# Or:
pnpm --filter @workspace/mobile-app test:scan-browser
```

The runner uses the Chromium executable on `PATH` (override with
`CHROMIUM_PATH`). It bundles the actual mobile `ScanScreen`, `VerifyScreen`,
`TagPicker`, generated `@workspace/api-client-react` hooks/functions, and
React Native Web. It starts a short-lived in-memory HTTP fixture and drives a
real headless Chromium page over the built-in Node 24 WebSocket/CDP client; no
Playwright package or dependency installation is needed.

## Browser assertions

- The gallery action reaches a real DOM `<input type="file">`; the selected PNG
  `File` is converted to the object URL/Blob used by the scan screen and sent
  with the actual generated `useExtractTextFromImage` hook as HTTP multipart.
- The fixture verifies the image multipart field, MIME type and exact bytes.
- The actual `useListTags` query receives a first-request HTTP 503, renders its
  failure in the production Verify screen, and succeeds when its
  `verify-tags-retry` control refetches the query. Edits and the original photo
  are checked again after recovery.
- Verify renders the same original image, allows title/content corrections and
  tag selection, and submits `source: "mobile"` plus the selected tag IDs.
- The actual shared `createRecord` function issues the save request. The
  browser query client invalidates the generated records-list key; the mounted
  `useListRecords` query refetches, and the saved row is visible on the list.
- Two rapid save presses during a deliberately delayed fixture response produce
  one HTTP save request and one list row.

## Boundaries and cleanup

Only the test shell's platform boundaries are replaced: Expo image-picker
selection is bridged to the browser file input; the Expo Router boundary
switches between the actual scan/review/list components; native haptics and
safe-area insets are neutralized; and the native offline/auth provider is
replaced by a small test provider. Expo Image is rendered with React Native
Web's browser Image component so the selected Blob URL is a real rendered DOM
image. The existing keyboard compatibility component is resolved to React
Native Web's `ScrollView`, matching its normal web-platform branch; native
keyboard movement is not exercised. The test provider still calls the
production generated `useListTags`, `createRecord`, and `useListRecords` APIs
and performs the same React Query list-key invalidation. A temporary fixture
bearer token exists only in process memory and is never written to disk.

The HTTP endpoints are deterministic, in-memory browser-fixture routes—not the
deployed API, Clerk verification, PostgreSQL route middleware, offline storage,
or a live OCR vendor. OCR returns a fixed response so this test verifies the
browser upload and client/server HTTP contract without using credentials or
persisting test records. The selected image, browser profile, bundle and local
fixture server are removed/stopped in the runner's `finally` cleanup.

The provider adapter does not prove production offline-queue synchronization or
its list invalidation: `tests/offline-provider.test.mjs` exercises that production
provider separately. Similarly, `tests/scan-upload.test.mjs` uses a URI-to-file
adapter for native multipart, not the actual iOS/Android network implementation.

## API integration suite

In a verified development environment, run:

```sh
pnpm --filter @workspace/api-server test
```

`src/test/api-integration.test.ts` exercises real Express OCR/record routes,
multipart parsing, role checks, development PostgreSQL persistence, listing and
idempotency. Only the identity verifier and OCR vendor are test substitutes.
Temporary identities, records, history and receipts are UUID-scoped and cleaned
up. The runner refuses production-marked environments; do not remove or override
the marker to make it pass. The final expanded API run was blocked by this guard,
so its new permission/upload-limit/provider-error cases remain unverified here.

## Manual mobile acceptance matrix

No iOS or Android device was available for this task. The native checks below
are **not run**; the browser automation does not claim to validate native
permissions, camera capture, native multipart URI handling, or soft keyboards.

| Platform | Status | Manual acceptance |
| --- | --- | --- |
| iOS physical device | Not run — device unavailable | Fresh install: grant camera and photo-library access; capture a document, then separately choose an existing gallery image. Verify denial/revocation paths remain recoverable, OCR displays the original image, edits/tags save once, and the returned list contains the mobile record. Confirm the native local-URI `FormData` upload reaches OCR intact. Use the soft keyboard to reach title, content, tags and Save; confirm the keyboard does not obscure the focused field or save action and taps work while it is open. |
| Android physical device | Not run — device unavailable | Fresh install: grant camera and photo/media access; capture a document, then separately choose an existing gallery image. Verify denial/revocation paths remain recoverable, OCR displays the original image, edits/tags save once, and the returned list contains the mobile record. Confirm the native local-URI `FormData` upload reaches OCR intact. Use the soft keyboard to reach title, content, tags and Save; confirm the keyboard does not obscure the focused field or save action and taps work while it is open. |
| Chromium desktop | Automated by the command above | Real browser `File` → object URL/`Blob` → generated OCR multipart request, actual tag-query failure/retry, image preservation, corrected fields/tags, single save, query invalidation and visible list refetch. Camera permission/capture is native-only and is not asserted here. |