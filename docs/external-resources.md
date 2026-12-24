# External Resources And Attribution

## Code Libraries

Runtime packages and exact versions are declared in `package.json` and `package-lock.json`.

| Resource | Use | License / source |
| --- | --- | --- |
| Vite | Development and production build | MIT, <https://github.com/vitejs/vite> |
| Supabase JS | Shared database client | MIT, <https://github.com/supabase/supabase-js> |
| Three.js | 3D event atlas | MIT, <https://github.com/mrdoob/three.js> |
| Lucide | Interface icons | ISC, <https://github.com/lucide-icons/lucide> |
| docx | Word export | MIT, <https://github.com/dolanmiu/docx> |
| jsPDF | PDF export | MIT, <https://github.com/parallax/jsPDF> |

## Models And Services

| Resource | Use | Notes |
| --- | --- | --- |
| DeepSeek API | Text analysis and AI chat | Local-Demo provider key is never committed |
| Zhipu GLM API | Image understanding and speech transcription | Local-Demo provider key is never committed |
| Supabase | Shared PostgreSQL archive | Public Demo has no user isolation |
| Vercel | Web hosting | Online Demo URL is listed in README |

## Fonts And Images

- Google Fonts: Manrope, DM Mono, and Noto Sans SC are loaded from `fonts.googleapis.com`; their upstream font licenses apply.
- Chat PDF exports load Noto Sans SC Regular from the app on demand via [@expo-google-fonts/noto-sans-sc](https://www.npmjs.com/package/@expo-google-fonts/noto-sans-sc). The [SIL Open Font License](../public/NotoSansSC-OFL.txt) is distributed with the app.
- Seed record photos use remote Unsplash URLs embedded in `app.js`. The images remain hosted by Unsplash and are Demo placeholders, not user evidence.
- `logo.png` is a team-provided project asset. The team must retain its creation/source record for any use beyond this submission.
- `docs/assets/myarchive-mobile-home.png` is a screenshot of the team's product UI captured on 2026-08-06 and contains no real user record.

## AI Assistance Disclosure

Codex assisted with code implementation, repository inspection, testing, and documentation. The team remains responsible for product direction, factual claims, source review, security decisions, and being able to explain the submitted system.
