/**
 * Capacidades do módulo IMOBILIÁRIO (ADR-0002, docs/imobiliario/tickets.md).
 *
 * `modulo: "imobiliario"`: sem o módulo instalado, a busca de imóveis some da tela
 * de capacidades, do agente publicado e do cliente MCP externo
 * (`deModuloDesligado`). O handler confere de novo por conta própria.
 *
 * Só no pacote `vender`, que é o pacote com que TODO agente nasce
 * (`PACOTE_PADRAO_DO_ONBOARDING`): fora dele, a Lia nasceria sem a busca e voltaria
 * a oferecer imóvel de memória. A `crm_search_products`, de que esta é a versão
 * com filtros de imóvel, está também em `atender` — mas `atender` está no teto
 * (31 de 31, `tests/unit/pacote-reserva-vaga-da-critica.test.ts`, medido em
 * 16/12/2026), e uma ferramenta a mais o tornaria impossível de ligar inteiro.
 * Segue selecionável uma a uma no modo avançado.
 */
import { declararTools } from "./tipos";

export const TOOLS_IMOVEIS = declararTools([
  {
    name: "crm_buscar_imoveis",
    category: "read",
    rotulo: "Buscar imóveis para o cliente",
    explicacao:
      "Procura os imóveis disponíveis que combinam com o que o cliente pediu (cidade, tipo, preço, quartos e as características que a imobiliária marcou para a busca) e devolve até 3, com foto e legenda. Guarda a busca no cliente para o corretor ver.",
    oQueToca: "Imóveis da imobiliária",
    risco: "seguro",
    pacotes: ["vender"],
    modulo: "imobiliario",
  },
  {
    // M06. No pacote `escalar`, o mesmo do `crm_request_human_handoff`, que ela
    // chama por dentro — e risco "atenção" como ele: tira a conversa da IA.
    // NÃO entra em `vender`: com a busca já ali, uma ferramenta a mais deixava
    // TODO outro pacote acima do teto para o agente recém-nascido ("evoluir"
    // passava a exigir 32 de 31, `pacote-reserva-vaga-da-critica.test.ts`,
    // medido em 17/12/2026). A Lia recebe esta ferramenta pelo pacote "Escalar"
    // ou marcada uma a uma.
    name: "crm_encaminhar_ao_corretor",
    category: "handoff",
    rotulo: "Encaminhar o cliente ao corretor",
    explicacao:
      "Passa o cliente qualificado (ou o proprietário que quer anunciar) a um corretor, pelo rodízio ou pela pessoa fixa do número, e manda ao corretor um resumo no WhatsApp dele — fora do horário comercial, às 8h. Depois disso a IA para de responder esse cliente.",
    oQueToca: "Atendimento e negócios",
    risco: "atencao",
    pacotes: ["escalar"],
    modulo: "imobiliario",
  },
]);
