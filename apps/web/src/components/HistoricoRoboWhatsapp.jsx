import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Loader2, History, RefreshCw } from 'lucide-react';

// Histórico de quem ligou/desligou o robô e a IA do WhatsApp (tabela config_alteracoes_log,
// preenchida por um gatilho no banco; somente leitura). Mostra as últimas alterações da empresa.
const NOME_CHAVE = { whatsapp_bot_ativo: 'Robô do WhatsApp', whatsapp_ia_ativa: 'IA do WhatsApp' };

const formatarQuando = (iso) => new Date(iso).toLocaleString('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo',
});

export default function HistoricoRoboWhatsapp() {
  const { empresaId } = useAuth();
  const [linhas, setLinhas] = useState(null);
  const [nomes, setNomes] = useState({});
  const [erro, setErro] = useState(null);
  const [carregando, setCarregando] = useState(false);

  const carregar = useCallback(async () => {
    if (!empresaId) return;
    setCarregando(true);
    setErro(null);
    try {
      const { data, error } = await supabase
        .from('config_alteracoes_log')
        .select('id, usuario_id, chave, valor_antes, valor_depois, origem, created_at')
        .eq('empresa_id', empresaId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      setLinhas(data || []);
      const ids = [...new Set((data || []).map((l) => l.usuario_id).filter(Boolean))];
      if (ids.length) {
        const { data: us } = await supabase.from('usuarios').select('id, nome, email').in('id', ids);
        setNomes(Object.fromEntries((us || []).map((u) => [u.id, u.nome || u.email])));
      }
    } catch (e) {
      setErro(e.message || 'Não foi possível carregar o histórico.');
    } finally {
      setCarregando(false);
    }
  }, [empresaId]);

  useEffect(() => { carregar(); }, [carregar]);

  const quem = (l) => {
    if (l.usuario_id) return nomes[l.usuario_id] || 'Usuário da equipe';
    return l.origem === 'service_role' ? 'Sistema (automático)' : 'Não identificado';
  };

  return (
    <div className="bg-white rounded-xl border p-4 space-y-3" data-testid="historico-robo">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Label className="text-gray-900 font-medium flex items-center gap-2"><History className="h-4 w-4" /> Histórico do robô</Label>
          <p className="text-sm text-gray-500">Quem ligou ou desligou o robô e a IA do WhatsApp (últimas 50 alterações).</p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={carregando} className="gap-1.5">
          {carregando ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Atualizar
        </Button>
      </div>

      {erro && <p className="text-sm text-red-600">{erro}</p>}
      {!erro && linhas === null && <p className="text-sm text-gray-400">Carregando…</p>}
      {!erro && linhas?.length === 0 && (
        <p className="text-sm text-gray-400">Ainda não há alterações registradas. O registro começou em 18/12/2026; a próxima vez que alguém ligar ou desligar aparece aqui.</p>
      )}

      {linhas?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-gray-500 border-b">
                <th className="py-2 pr-3 font-semibold">Quando</th>
                <th className="py-2 pr-3 font-semibold">Quem</th>
                <th className="py-2 pr-3 font-semibold">O quê</th>
                <th className="py-2 font-semibold">Ação</th>
              </tr>
            </thead>
            <tbody>
              {linhas.map((l) => (
                <tr key={l.id} className="border-b last:border-0">
                  <td className="py-2 pr-3 whitespace-nowrap tabular-nums text-gray-700">{formatarQuando(l.created_at)}</td>
                  <td className="py-2 pr-3 text-gray-900">{quem(l)}</td>
                  <td className="py-2 pr-3 text-gray-700">{NOME_CHAVE[l.chave] || l.chave}</td>
                  <td className="py-2">
                    <span className={`rounded px-2 py-0.5 text-xs font-bold text-white ${l.valor_depois ? 'bg-green-600' : 'bg-red-600'}`}>
                      {l.valor_depois ? 'Ligou' : 'Desligou'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
