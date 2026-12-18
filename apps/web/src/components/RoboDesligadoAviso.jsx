import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { Bot, Loader2 } from 'lucide-react';

// Faixa vermelha fixa (montada no DashboardLayout) enquanto o robô do WhatsApp está DESLIGADO.
// Só aparece para quem tem cardápio ativo e WhatsApp configurado. Sem ele, cliente que escreve
// fora do atendimento fica sem resposta. O mesmo botão "Ligar agora" da barra de atalhos.
// Sincroniza com a barra de atalhos pelo evento 'reddu:robo-alterado'.
export const EVENTO_ROBO_ALTERADO = 'reddu:robo-alterado';

export default function RoboDesligadoAviso() {
  const { empresaId } = useAuth();
  const { toast } = useToast();
  const [desligado, setDesligado] = useState(false);
  const [ligando, setLigando] = useState(false);

  const carregar = useCallback(async () => {
    if (!empresaId) return;
    const [{ data: emp }, { data: wa }] = await Promise.all([
      supabase.from('empresas').select('cardapio_ativo, cardapio_config').eq('id', empresaId).maybeSingle(),
      supabase.from('whatsapp_configuracoes').select('instance_name').eq('empresa_id', empresaId).maybeSingle(),
    ]);
    setDesligado(!!emp?.cardapio_ativo && !!wa?.instance_name && !emp?.cardapio_config?.whatsapp_bot_ativo);
  }, [empresaId]);

  useEffect(() => { carregar(); }, [carregar]);
  useEffect(() => {
    if (!empresaId) return undefined;
    const t = setInterval(carregar, 60000);
    window.addEventListener(EVENTO_ROBO_ALTERADO, carregar);
    return () => { clearInterval(t); window.removeEventListener(EVENTO_ROBO_ALTERADO, carregar); };
  }, [empresaId, carregar]);

  const ligar = async () => {
    setLigando(true);
    try {
      const { data: atual, error: e1 } = await supabase.from('empresas').select('cardapio_config').eq('id', empresaId).single();
      if (e1) throw e1;
      const novo = { ...(atual?.cardapio_config || {}), whatsapp_bot_ativo: true };
      const { data: gravado, error: e2 } = await supabase.from('empresas').update({ cardapio_config: novo }).eq('id', empresaId).select('id');
      if (e2) throw e2;
      if (!gravado || gravado.length === 0) throw new Error('Sem permissão para alterar a loja. Peça a um administrador.');
      setDesligado(false);
      window.dispatchEvent(new Event(EVENTO_ROBO_ALTERADO));
      toast({ title: 'Robô do WhatsApp ligado' });
    } catch (err) {
      toast({ title: 'Não foi possível ligar o robô', description: err.message, variant: 'destructive' });
    } finally {
      setLigando(false);
    }
  };

  if (!desligado) return null;

  return (
    <div role="alert" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-red-600 px-4 py-2 text-sm font-semibold text-white">
      <Bot className="h-4 w-4 shrink-0" />
      <span>O robô do WhatsApp está DESLIGADO: clientes que escrevem não recebem resposta automática.</span>
      <button
        type="button"
        onClick={ligar}
        disabled={ligando}
        className="inline-flex items-center gap-1.5 rounded-md bg-white px-3 py-1 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
      >
        {ligando && <Loader2 className="h-3 w-3 animate-spin" />}
        Ligar agora
      </button>
    </div>
  );
}
