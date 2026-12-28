import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { supabase } from '@/lib/customSupabaseClient';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const usd = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' }).format(Number(v) || 0);
const numero = (txt) => Number(String(txt).replace(/\./g, '').replace(',', '.'));
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

// Badge do saldo da Claude (IA do robô). Só para super admin (a chave da IA é da
// plataforma). A Anthropic não informa o saldo pela API: o valor mostrado é o saldo
// que você informou menos o gasto estimado desde então; se a Claude recusar por falta
// de crédito, fica vermelho na hora.
export default function ClaudeSaldoBadge() {
  const { toast } = useToast();
  const [info, setInfo] = useState(null);
  const [aberto, setAberto] = useState(false);
  const [saldo, setSaldo] = useState('');
  const [amarelo, setAmarelo] = useState('');
  const [vermelho, setVermelho] = useState('');
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    const { data, error } = await supabase.rpc('rpc_claude_saldo');
    if (!error && data) setInfo(data);
  }, []);

  useEffect(() => {
    carregar();
    const t = setInterval(carregar, 60000);
    return () => clearInterval(t);
  }, [carregar]);

  if (!info) return null;

  const semSaldo = !!info.sem_saldo_em;
  const est = info.saldo_estimado_usd;
  let cor = 'bg-gray-100 text-gray-700 border-gray-300';
  let texto = 'Claude: informar saldo';
  if (semSaldo) { cor = 'bg-red-600 text-white border-red-700 animate-pulse'; texto = 'Claude sem saldo!'; }
  else if (info.informado) {
    texto = `Claude ${usd(est)}`;
    if (est <= Number(info.aviso_vermelho_usd)) cor = 'bg-red-100 text-red-800 border-red-300';
    else if (est <= Number(info.aviso_amarelo_usd)) cor = 'bg-amber-100 text-amber-800 border-amber-300';
    else cor = 'bg-green-100 text-green-800 border-green-300';
  }

  const abrir = () => {
    setSaldo(info.informado && !semSaldo ? Number(est).toFixed(2).replace('.', ',') : '');
    setAmarelo(Number(info.aviso_amarelo_usd).toFixed(2).replace('.', ','));
    setVermelho(Number(info.aviso_vermelho_usd).toFixed(2).replace('.', ','));
    setAberto(true);
  };

  const salvar = async () => {
    const s = numero(saldo); const a = numero(amarelo); const v = numero(vermelho);
    if (!Number.isFinite(s) || s < 0) { toast({ title: 'Informe o saldo atual em dólar (ex.: 25,00).', variant: 'destructive' }); return; }
    if (!Number.isFinite(a) || !Number.isFinite(v) || a < v) { toast({ title: 'O aviso amarelo precisa ser maior ou igual ao vermelho.', variant: 'destructive' }); return; }
    setSalvando(true);
    const { error } = await supabase.rpc('rpc_claude_definir_saldo', { p_saldo: s, p_amarelo: a, p_vermelho: v });
    setSalvando(false);
    if (error) { toast({ title: 'Não foi possível salvar', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Saldo da Claude atualizado' });
    setAberto(false);
    carregar();
  };

  return (
    <>
      <button
        type="button"
        onClick={abrir}
        title="Saldo estimado da Claude (IA do robô) — clique para ver ou atualizar"
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-extrabold whitespace-nowrap ${cor}`}
      >
        <Sparkles className="h-3.5 w-3.5" />
        {texto}
      </button>

      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Saldo da Claude (IA do robô)</DialogTitle>
            <DialogDescription>
              O saldo real só aparece no Console da Anthropic. Aqui fica uma estimativa: o saldo que você informa menos o gasto calculado pelo uso do robô.
            </DialogDescription>
          </DialogHeader>

          {semSaldo && (
            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 font-semibold">
              A Claude recusou a última chamada por falta de crédito ({dataHora(info.sem_saldo_em)}). O robô não consegue responder até você recarregar. Depois de recarregar, informe o novo saldo abaixo.
            </div>
          )}

          {info.informado ? (
            <div className="rounded-lg bg-gray-50 border border-gray-200 p-3 text-sm space-y-1">
              <p>Saldo informado: <b>{usd(info.saldo_informado_usd)}</b> em {dataHora(info.informado_em)}</p>
              <p>Gasto estimado desde então: <b>{usd(info.gasto_desde_informado_usd)}</b></p>
              <p>Saldo estimado agora: <b>{usd(est)}</b></p>
              {info.gasto_medio_dia_usd != null && (
                <p className="text-gray-600">
                  Gasto médio: {usd(info.gasto_medio_dia_usd)}/dia
                  {info.dias_restantes != null && <> · dura cerca de <b>{info.dias_restantes}</b> dia(s)</>}
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-gray-600">Ainda não há saldo informado. Confira no Console (Plans &amp; Billing) e digite abaixo.</p>
          )}

          <div className="space-y-3">
            <label className="block text-sm font-semibold text-gray-800">
              Saldo atual no Console (US$)
              <Input inputMode="decimal" value={saldo} onChange={(e) => setSaldo(e.target.value)} placeholder="ex.: 25,00" className="mt-1" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-semibold text-gray-700">
                Avisar amarelo abaixo de (US$)
                <Input inputMode="decimal" value={amarelo} onChange={(e) => setAmarelo(e.target.value)} className="mt-1" />
              </label>
              <label className="block text-xs font-semibold text-gray-700">
                Avisar vermelho abaixo de (US$)
                <Input inputMode="decimal" value={vermelho} onChange={(e) => setVermelho(e.target.value)} className="mt-1" />
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setAberto(false)}>Fechar</Button>
            <Button onClick={salvar} disabled={salvando}>
              {salvando && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Salvar saldo
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
