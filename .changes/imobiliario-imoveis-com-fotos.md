---
impacto: capacidade_nova
secao: adicionado
titulo: Imóveis com fotos, filtros e permissão do corretor
---

Com o módulo **Imobiliário** instalado, a tela **Imóveis** passa a cadastrar, editar e listar imóveis: finalidade, tipo, cidade, bairro, preço, condomínio, quartos, suítes, vagas, área, descrição, link e situação. Cada imóvel recebe até 5 fotos, e a primeira é a capa na lista. A ordem muda pelos botões de cada foto, também no celular.

A lista filtra por cidade, finalidade, faixa de preço, quartos e situação, e o filtro fica no endereço da página. Só imóvel **Disponível** é oferecido pelo atendente de IA: reservado, vendido, alugado e inativo saem da busca dele.

O gestor decide em **Imóveis › Corretores podem cadastrar imóveis** se o corretor também cadastra. Desligado (o padrão), o corretor só consulta, e o banco recusa a gravação mesmo vinda da API.

Para integrações: `/api/v1/imoveis` (listar e cadastrar), `/api/v1/imoveis/{id}` (ler e editar), `/api/v1/imoveis/{id}/status`, `/api/v1/imoveis/{id}/fotos` e `/api/v1/imoveis/configuracao`, com a sessão do painel.
