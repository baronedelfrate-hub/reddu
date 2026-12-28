import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from '@/components/ui/table';
import { Loader2, MapPin } from 'lucide-react';

export default function OperationalDashboardTables() {
  const { empresaId } = useAuth();
  
  const [distribuicao, setDistribuicao] = useState([]);
  
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchTablesData = async () => {
    if (!empresaId) return;
    try {
      setIsLoading(true);
      setError(null);

      // Se travar por mais de 15s (rede lenta/instável), desiste e mostra
      // um jeito de tentar de novo — antes ficava preso no loading pra
      // sempre, sem nenhuma saída pro usuário.
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Tempo esgotado ao carregar. Tente novamente.')), 15000)
      );

      const dadosPromise = Promise.all([
        supabase
          .from('lotes')
          .select('quantidade, data_validade, numero_lote, produto_id, tipo_lote, local_id, locais(nome), produtos(nome)')
          .eq('empresa_id', empresaId)
          .eq('ativo', true)
          .eq('lote_devolvido', false),
        supabase
          .from('locais')
          .select('id, tipo')
          .eq('empresa_id', empresaId)
      ]);

      const [lotesRes, locaisRes] = await Promise.race([dadosPromise, timeoutPromise]);

      if (lotesRes.error) throw lotesRes.error;
      if (locaisRes.error) throw locaisRes.error;

      const tipoLocalMap = {};
      (locaisRes.data || []).forEach(l => { tipoLocalMap[l.id] = l.tipo; });

      // Só considera lotes ainda válidos (não vencidos) pra estoque atual —
      // mesmo critério já usado no resto do Dashboard.
      const todayStr = new Date().toISOString().split('T')[0];
      const lotesValidos = (lotesRes.data || []).filter(l => !l.data_validade || l.data_validade > todayStr);

      // 1. Distribuição — em mercados, só conta bandeja (é o que realmente
      // fica exposto pra venda ali; outros tipos de lote não fazem sentido
      // aparecer como "estoque do mercado").
      const distMap = {};
      lotesValidos.forEach(l => {
        const ehMercado = tipoLocalMap[l.local_id] === 'Mercado';
        if (ehMercado && l.tipo_lote !== 'bandeja') return;
        const localNome = l.locais?.nome || 'Desconhecido';
        distMap[localNome] = (distMap[localNome] || 0) + (l.quantidade || 0);
      });
      const distribuicaoData = Object.entries(distMap)
        .map(([nome, qtd]) => ({ local_nome: nome, quantidade_atual: qtd }))
        .sort((a, b) => b.quantidade_atual - a.quantidade_atual);

      setDistribuicao(distribuicaoData);

    } catch (err) {
      console.error('Error fetching operational tables:', err);
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTablesData();
  }, [empresaId]);

  if (error) {
    return (
      <div className="text-red-500 p-4 bg-red-50 rounded-lg border border-red-200 flex items-center justify-between gap-3 flex-wrap">
        <span>Erro ao carregar tabelas: {error}</span>
        <button onClick={fetchTablesData} className="text-sm font-semibold bg-white border border-red-200 text-red-600 px-3 py-1.5 rounded-lg hover:bg-red-50">
          Tentar novamente
        </button>
      </div>
    );
  }

  const formatNumber = (num) => new Intl.NumberFormat('pt-BR').format(num || 0);
  const formatDate = (dateString) => new Date(dateString).toLocaleDateString('pt-BR');

  return (
    <div className="grid grid-cols-1 gap-6">
      {/* Table 1: Distribuição */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden flex flex-col h-96">
        <div className="p-4 border-b border-gray-100 flex items-center gap-2 bg-gray-50/50">
          <MapPin className="h-5 w-5 text-[var(--color-primary)]" />
          <div>
            <h3 className="font-semibold text-gray-900">Distribuição por Local</h3>
            <p className="text-[10px] text-gray-400">Em mercados, só bandejas</p>
          </div>
        </div>
        <div className="overflow-y-auto flex-1 p-0">
          <Table>
            <TableHeader className="sticky top-0 bg-white shadow-sm z-10">
              <TableRow>
                <TableHead>Local</TableHead>
                <TableHead className="text-right">Quantidade</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={2} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto text-gray-400" /></TableCell></TableRow>
              ) : distribuicao.length === 0 ? (
                <TableRow><TableCell colSpan={2} className="text-center py-8 text-gray-500">Sem dados</TableCell></TableRow>
              ) : (
                distribuicao.map((item, idx) => (
                  <TableRow key={idx}>
                    <TableCell className="font-medium">{item.local_nome}</TableCell>
                    <TableCell className="text-right">{formatNumber(item.quantidade_atual)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}