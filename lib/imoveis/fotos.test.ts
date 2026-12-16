import { describe, expect, it } from "vitest";

import { capaDoImovel, moverFoto } from "@/lib/imoveis/fotos";

const fotos = ["org/p/a.jpg", "org/p/b.jpg", "org/p/c.png"];

describe("fotos do imóvel", () => {
  it("a capa é a primeira foto; sem foto, não há capa", () => {
    expect(capaDoImovel(fotos)).toBe("org/p/a.jpg");
    expect(capaDoImovel([])).toBeNull();
    expect(capaDoImovel(null)).toBeNull();
  });

  it("trazer a terceira foto para o começo muda a capa", () => {
    const nova = moverFoto(fotos, 2, 0);
    expect(nova).toEqual(["org/p/c.png", "org/p/a.jpg", "org/p/b.jpg"]);
    expect(capaDoImovel(nova)).toBe("org/p/c.png");
  });

  it("mover uma posição para a direita troca com a vizinha", () => {
    expect(moverFoto(fotos, 0, 1)).toEqual(["org/p/b.jpg", "org/p/a.jpg", "org/p/c.png"]);
  });

  it("posição fora da lista não muda nada e não altera a lista original", () => {
    expect(moverFoto(fotos, 0, 5)).toEqual(fotos);
    expect(moverFoto(fotos, -1, 0)).toEqual(fotos);
    moverFoto(fotos, 2, 0);
    expect(fotos).toEqual(["org/p/a.jpg", "org/p/b.jpg", "org/p/c.png"]);
  });
});
