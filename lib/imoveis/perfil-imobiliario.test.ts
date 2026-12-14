/**
 * O menu da imobiliária (M00): nada marcado "Desligar" no ticket aparece para
 * o gestor nem para o corretor.
 *
 * A lista abaixo é escrita à mão a partir de `docs/imobiliario/tickets.md`
 * (seção "Configuração do servidor das imobiliárias") — fonte independente do
 * perfil, para o teste não passar por construção.
 */
import { describe, expect, it } from "vitest";

import { permitidos } from "@/lib/navigation/interface";

import { modulosDaImobiliaria } from "./perfil-imobiliario";

const DESLIGAR_NO_TICKET = [
  "honorarios",
  "financeiro", // Comandas
  "catalogo_servicos",
  "lista_de_espera",
  "amigo",
  "reservas_de_lugar",
  "revisao_por_km",
  "link_de_pagamento",
  "cold_call",
  "conferir_whatsapp",
  "cadencias",
  "ouvidoria",
  "canal_bot",
  "menu_de_atendimento",
  "status_whatsapp",
  "mcp_por_agente",
  "setores",
  "login_codex",
];

describe("menu da imobiliária", () => {
  it.each(["manager", "agent"] as const)("o %s não vê nenhum recurso marcado Desligar", (papel) => {
    const menu = permitidos(false, papel, modulosDaImobiliaria());

    expect(menu.filter((d) => d.modulo && DESLIGAR_NO_TICKET.includes(d.modulo)).map((d) => d.href)).toEqual([]);
  });

  it("o gestor vê a porta de um recurso marcado Ligar (controle positivo)", () => {
    const menu = permitidos(false, "manager", modulosDaImobiliaria());

    expect(menu.some((d) => d.modulo === "painel_atendimento" || d.modulo === "avisos")).toBe(true);
  });
});
