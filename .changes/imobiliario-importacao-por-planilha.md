---
impacto: capacidade_nova
secao: adicionado
titulo: O gestor cadastra e atualiza muitos imóveis de uma vez por planilha
---

Com o módulo **Imobiliário** instalado, o gestor tem o botão **Planilha** na tela de **Imóveis**. Ali ele baixa uma planilha com todos os imóveis de hoje, com uma coluna para cada campo personalizado, edita no Excel ou no Google Planilhas e envia de volta em CSV ou XLSX, com até 2 MB e 2.000 linhas.

O **Código** de cada linha decide o que acontece. Um código que já existe atualiza o imóvel, sem diferenciar maiúscula de minúscula. Um código novo cadastra um imóvel novo, e aí a linha precisa de título, finalidade, tipo, cidade e preço. Reenviar a mesma planilha atualiza e nunca duplica. Coluna que não está na planilha não muda nada, e célula vazia apaga o valor. Finalidade, tipo e situação são escritos como aparecem na tela ("Venda", "Casa", "Disponível"), e os campos personalizados são achados pelo nome da coluna.

A linha com problema não impede as outras de entrar: o resultado aparece na tela, com quantos imóveis foram criados e atualizados e cada linha que ficou de fora com o motivo, por exemplo "preço não reconhecido" ou "sem cidade". A lista **Últimas importações** mostra quando, quem enviou, o arquivo e o resultado de cada envio, e cada importação entra na auditoria.

As fotos continuam sendo enviadas pela tela de cada imóvel: a planilha não mexe nelas. O corretor, mesmo com permissão para cadastrar, continua cadastrando um imóvel por vez pela tela.
