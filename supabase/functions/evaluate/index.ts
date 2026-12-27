// 사업 아이템 평가. 내용은 전부 _shared/evaluate.js (로컬 미리보기와 같은 코드).
// Deploy: supabase functions deploy evaluate --no-verify-jwt
import { handle } from '../_shared/evaluate.js'

Deno.serve((req: Request) => handle(req, {
  url: Deno.env.get('SUPABASE_URL')!,
  anonKey: Deno.env.get('SUPABASE_ANON_KEY')!,
  geminiKey: Deno.env.get('GEMINI_API_KEY')!,
}))
