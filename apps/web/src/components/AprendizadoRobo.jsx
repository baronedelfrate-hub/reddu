import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Loader2, GraduationCap, Check, X, RefreshCw } from 'lucide-react';

// Aprendizado supervisionado da IA do WhatsApp: mostra respostas que a equipe deu aos clientes
// (pelo celular da loja ou pelo painel). Só o que for aprovado aqui vira exemplo para a IA.
// Antes de aprovar dá para editar o texto (tirar nomes, endereços, valores específicos).
const formatarQuando = (iso) => new Date(iso).toLocaleString('pt-BR', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo',
});

function CartaoCandidato({ item, onAprovar, onDescartar, ocupado }) {
  const [pergunta, setPergunta] = useState(item.pergunta);
  const [resposta, setResposta] = useState(item.resposta);
  return (
    <div className="rounded-lg border p-3 space-y-2">
      <p className="text-xs text-muted-foreground">{formatarQuando(item.quando)} · {item.origem === 'painel' ? 'painel' : 'celular da loja'}</p>
      <div className="space-y-1">
        <Label className="text-xs">Cliente perguntou</Label>
        <Textarea value={pergunta} onChange={(e) => setPergunta(e.target.value)} rows={2} maxLength={600} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Equipe respondeu</Label>
        <Textarea value={resposta} onChange={(e) => setResposta(e.target.value)} rows={3} maxLength={1500} />
      </div>
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="outline" disabled={ocupado} onClick={() => onDescartar(item)}>
          <X className="h-4 w-4 mr-1" /> Descartar
        </Button>
        <Button size="sm" disabled={ocupado || !pergunta.trim() || !resposta.trim()}
          onClick={() => onAprovar(item, pergunta.trim(), resposta.trim())}>
          <Check className="h-4 w-4 mr-1" /> Aprovar
        </Button>
      </div>
    </div>
  );
}

export default function AprendizadoRobo() {
  const { empresaId } = useAuth();
  const { toast } = useToast();
  const [aba, setAba] = useState('pendentes');
  const [candidatos, setCandidatos] = useState(null);
  const [aprovados, setAprovados] = useState(null);
  const [carregando, setCarregando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(async () => {
    if (!empresaId) return;
    setCarregando(true);
    try {
      const [c, a] = await Promise.all([
        supabase.rpc('rpc_candidatos_aprendizado', { p_limite: 30 }),
        supabase.from('ia_aprendizados').select('id, pergunta, resposta, created_at')
          .eq('empresa_id', empresaId).eq('status', 'aprovado').order('created_at', { ascending: false }).limit(100),
      ]);
      if (c.error) throw c.error;
      if (a.error) throw a.error;
      setCandidatos(c.data || []);
      setAprovados(a.data || []);
    } catch (e) {
      toast({ variant: 'destructive', title: 'Não foi possível carregar', description: e.message });
    } finally {
      setCarregando(false);
    }
  }, [empresaId, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const decidir = async (item, status, pergunta, resposta) => {
    setOcupado(true);
    try {
      const { error } = await supabase.from('ia_aprendizados').insert({
        empresa_id: empresaId,
        mensagem_resposta_id: item.mensagem_id,
        pergunta: pergunta ?? item.pergunta,
        resposta: resposta ?? item.resposta,
        status,
      });
      if (error) throw error;
      setCandidatos((l) => (l || []).filter((x) => x.mensagem_id !== item.mensagem_id));
      if (status === 'aprovado') await carregar();
    } catch (e) {
      toast({ variant: 'destructive', title: 'Não foi possível salvar', description: e.message });
    } finally {
      setOcupado(false);
    }
  };

  const remover = async (id) => {
    setOcupado(true);
    try {
      const { error } = await supabase.from('ia_aprendizados').update({ status: 'descartado' }).eq('id', id);
      if (error) throw error;
      setAprovados((l) => (l || []).filter((x) => x.id !== id));
    } catch (e) {
      toast({ variant: 'destructive', title: 'Não foi possível remover', description: e.message });
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="space-y-3 pt-4 border-t">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold flex items-center gap-2"><GraduationCap className="h-5 w-5" /> Treinar a IA com respostas da equipe</h3>
        <Button size="sm" variant="ghost" onClick={carregar} disabled={carregando}>
          {carregando ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Aprove as respostas que você quer que a IA use como exemplo de tom e conteúdo. Nada é usado sem a sua aprovação.
        Antes de aprovar, apague nomes, endereços, telefones e valores específicos do texto.
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant={aba === 'pendentes' ? 'default' : 'outline'} onClick={() => setAba('pendentes')}>
          Para revisar{candidatos ? ` (${candidatos.length})` : ''}
        </Button>
        <Button size="sm" variant={aba === 'aprovados' ? 'default' : 'outline'} onClick={() => setAba('aprovados')}>
          Aprovados{aprovados ? ` (${aprovados.length})` : ''}
        </Button>
      </div>

      {aba === 'pendentes' && (
        <div className="space-y-3">
          {candidatos && candidatos.length === 0 && <p className="text-sm text-muted-foreground">Nada novo para revisar.</p>}
          {(candidatos || []).map((c) => (
            <CartaoCandidato key={c.mensagem_id} item={c} ocupado={ocupado}
              onAprovar={(it, p, r) => decidir(it, 'aprovado', p, r)}
              onDescartar={(it) => decidir(it, 'descartado')} />
          ))}
        </div>
      )}

      {aba === 'aprovados' && (
        <div className="space-y-2">
          {aprovados && aprovados.length === 0 && <p className="text-sm text-muted-foreground">Nenhum exemplo aprovado ainda.</p>}
          {(aprovados || []).map((a) => (
            <div key={a.id} className="rounded-lg border p-3 text-sm space-y-1">
              <p><span className="text-muted-foreground">Cliente:</span> {a.pergunta}</p>
              <p><span className="text-muted-foreground">Resposta:</span> {a.resposta}</p>
              <div className="flex justify-end">
                <Button size="sm" variant="outline" disabled={ocupado} onClick={() => remover(a.id)}>Remover</Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
