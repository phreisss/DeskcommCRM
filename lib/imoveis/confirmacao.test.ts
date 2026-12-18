import { describe, expect, it } from "vitest";

import { ehConfirmacaoDoCorretor, escolherProximoCorretor, vencimentoDoPrazo } from "./confirmacao";

describe("o próximo corretor do repasse (M07)", () => {
  const ana = { userId: "a", currentLoad: 0, lastAssignedAt: 3_000 };
  const bia = { userId: "b", currentLoad: 0, lastAssignedAt: 1_000 };
  const caio = { userId: "c", currentLoad: 0, lastAssignedAt: 2_000 };

  it("pula quem já recebeu e segue a ordem do rodízio (há mais tempo sem receber primeiro)", () => {
    expect(escolherProximoCorretor([ana, bia, caio], ["b"])).toBe("c");
  });

  it("quando todos já receberam, não há próximo — o repasse para, sem laço", () => {
    expect(escolherProximoCorretor([ana, bia, caio], ["a", "b", "c"])).toBeNull();
  });

  it("sem ninguém elegível, não há próximo", () => {
    expect(escolherProximoCorretor([], [])).toBeNull();
  });
});

const SP = "America/Sao_Paulo";

describe("o prazo do 'ok' só anda no horário comercial (M07)", () => {
  it.each([
    ["terça 10h → 10h15", "2026-12-22T13:00:00Z", "2026-12-22T13:15:00Z"],
    ["terça 19h50 → quarta 8h05", "2026-12-22T22:50:00Z", "2026-12-23T11:05:00Z"],
    ["sábado 19h55 → segunda 8h10 (domingo não conta)", "2026-12-26T22:55:00Z", "2026-12-28T11:10:00Z"],
    ["domingo 3h → segunda 8h15", "2026-12-27T06:00:00Z", "2026-12-28T11:15:00Z"],
  ])("15 minutos: %s", (_nome, inicio, vence) => {
    expect(vencimentoDoPrazo(new Date(inicio), 15, SP).toISOString()).toBe(new Date(vence).toISOString());
  });
});

describe("o que conta como o 'ok' do corretor (M07)", () => {
  it.each(["ok", "OK", " Ok! ", "ok.", "okay", "Okay!", "👍", "Recebido", "ciente", "CIENTE."])(
    "'%s' confirma",
    (texto) => {
      expect(ehConfirmacaoDoCorretor(texto)).toBe(true);
    },
  );

  it.each(["", "   ", "não", "ok, mas hoje não consigo", "okk", "recebido o resumo, ligo amanhã", "👍👎", null, undefined])(
    "'%s' não confirma — segue como mensagem normal",
    (texto) => {
      expect(ehConfirmacaoDoCorretor(texto)).toBe(false);
    },
  );
});
