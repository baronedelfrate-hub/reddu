import React from 'react';
import { Loader2 } from 'lucide-react';

export default function ExecutiveSummaryCards({ data, isLoading, error }) {
  if (error) {
    return <div className="text-red-500 p-4 bg-red-50 rounded-lg border border-red-200">Erro ao carregar resumo: {error}</div>;
  }

  const formatNumber = (num) => new Intl.NumberFormat('pt-BR').format(num || 0);

  return (
    <>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
      {/* Card 3: Produto Mais Vendido */}
      <div className="rounded-xl shadow-lg hover:shadow-2xl transition-shadow p-6 bg-gradient-to-br from-purple-500 to-purple-600 text-white relative overflow-hidden">
        <h3 className="text-purple-100 font-medium text-lg mb-2">Produto Mais Vendido</h3>
        {isLoading ? (
          <Loader2 className="h-8 w-8 animate-spin text-white/70 mt-2" />
        ) : (
          <div>
            <p className="text-xl font-bold truncate" title={data?.produto_mais_vendido_nome || 'N/A'}>
              {data?.produto_mais_vendido_nome || 'Nenhum'}
            </p>
            <p className="text-purple-200 text-sm mt-1">{formatNumber(data?.quantidade_mais_vendido)} unidades vendidas</p>
          </div>
        )}
      </div>

      {/* Card 4: Maior Estoque Parado */}
      <div className="rounded-xl shadow-lg hover:shadow-2xl transition-shadow p-6 bg-gradient-to-br from-orange-500 to-orange-600 text-white relative overflow-hidden">
        <h3 className="text-orange-100 font-medium text-lg mb-2">Maior Estoque Parado</h3>
        {isLoading ? (
          <Loader2 className="h-8 w-8 animate-spin text-white/70 mt-2" />
        ) : (
          <div>
            <p className="text-xl font-bold truncate" title={data?.produto_maior_estoque_parado_nome || 'N/A'}>
              {data?.produto_maior_estoque_parado_nome || 'Nenhum'}
            </p>
            <p className="text-orange-200 text-sm mt-1">{formatNumber(data?.quantidade_estoque_parado)} unidades em estoque</p>
          </div>
        )}
      </div>
    </div>

    </>
  );
}