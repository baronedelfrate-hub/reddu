// Registro do uso da API da Claude (tokens e custo estimado) e aviso de falta de saldo.
// Alimenta a badge "Claude US$ ..." do sistema. Nunca derruba a função que chama:
// qualquer falha aqui só vai para o log.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

function cliente() {
  return createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
}

// Chamar depois de cada resposta OK da API (usage = campo "usage" da resposta).
export async function registrarUsoClaude(
  funcao: string, modelo: string, usage: { input_tokens?: number; output_tokens?: number } | null | undefined, empresaId?: string | null,
) {
  try {
    const { error } = await cliente().rpc('claude_registrar_uso', {
      p_funcao: funcao,
      p_modelo: modelo,
      p_tokens_entrada: Number(usage?.input_tokens || 0),
      p_tokens_saida: Number(usage?.output_tokens || 0),
      p_empresa_id: empresaId ?? null,
    });
    if (error) console.error('[claude_uso] erro ao registrar uso:', error.message);
  } catch (e) {
    console.error('[claude_uso] erro ao registrar uso:', e);
  }
}

// Chamar quando a API devolver erro (corpo em texto): se for falta de saldo,
// a badge passa a mostrar "sem saldo" na hora.
export async function checarErroClaude(status: number, corpo: string) {
  try {
    if (status === 400 && /credit balance|billing/i.test(corpo || '')) {
      const { error } = await cliente().rpc('claude_marcar_sem_saldo', { p_motivo: String(corpo).slice(0, 300) });
      if (error) console.error('[claude_uso] erro ao marcar sem saldo:', error.message);
    }
  } catch (e) {
    console.error('[claude_uso] erro ao marcar sem saldo:', e);
  }
}
