// @vitest-environment node
// (o FormData do jsdom não atravessa o `NextRequest`; o envio multipart é do Node)
/**
 * AS FOTOS DO IMÓVEL PELA API (M02). A rota escreve com o service role (o
 * corretor liberado também envia foto), então os três portões são dela:
 * permissão do ATOR no banco, imóvel DESTA organização, e `organization_id` em
 * toda leitura e escrita.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  liberado: true,
  ehImovel: true,
  fotos: [] as string[],
  gravadas: null as string[] | null,
  eqsDoUpdate: [] as Array<[string, unknown]>,
  upload: vi.fn(async () => ({ error: null })),
  remove: vi.fn(async () => ({ error: null })),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string) =>
      nome === "fn_imobiliario_pode_cadastrar"
        ? { data: m.liberado, error: null }
        : { data: null, error: null },
    storage: { from: () => ({ upload: m.upload, remove: m.remove }) },
    from: (tabela: string) => {
      const eqs: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => {
        eqs.push([c, v]);
        return q;
      };
      q.update = (valor: { fotos: string[] }) => {
        m.gravadas = valor.fotos;
        m.eqsDoUpdate = eqs;
        return q;
      };
      q.maybeSingle = async () => {
        if (tabela === "imoveis_detalhes")
          return { data: m.ehImovel ? { product_id: IMOVEL } : null, error: null };
        if (m.gravadas) return { data: { id: IMOVEL }, error: null };
        return { data: { fotos: m.fotos }, error: null };
      };
      return q;
    },
  }),
}));

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const IMOVEL = "44444444-4444-4444-8444-444444444444";
const foto = (n: number) => `${ORG}/${IMOVEL}/0000000${n}-0000-4000-8000-000000000000.jpg`;
const params = { params: Promise.resolve({ id: IMOVEL }) };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function envio(): NextRequest {
  const form = new FormData();
  form.set("file", new File([PNG], "sala.png", { type: "image/png" }));
  return new NextRequest(`http://localhost/api/v1/imoveis/${IMOVEL}/fotos`, {
    method: "POST",
    body: form,
  });
}

function ordem(fotos: string[]): NextRequest {
  return new NextRequest(`http://localhost/api/v1/imoveis/${IMOVEL}/fotos`, {
    method: "PUT",
    body: JSON.stringify({ fotos }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.liberado = true;
  m.ehImovel = true;
  m.fotos = [];
  m.gravadas = null;
  m.eqsDoUpdate = [];
  m.requireRole.mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  });
});

describe("POST /api/v1/imoveis/:id/fotos", () => {
  it("corretor sem a permissão: 403, nada sobe", async () => {
    m.liberado = false;
    const { POST } = await import("./route");

    const r = await POST(envio(), params);

    expect(r.status).toBe(403);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it("item que não é imóvel desta organização: 404, nada sobe", async () => {
    m.ehImovel = false;
    const { POST } = await import("./route");

    const r = await POST(envio(), params);

    expect(r.status).toBe(404);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it("corretor liberado: a foto sobe no caminho da organização e entra no fim da lista", async () => {
    m.fotos = [foto(1)];
    const { POST } = await import("./route");

    const r = await POST(envio(), params);

    expect(r.status).toBe(200);
    const caminho = (m.upload.mock.calls[0] as unknown as [string])[0];
    expect(caminho.startsWith(`${ORG}/${IMOVEL}/`)).toBe(true);
    expect(caminho.endsWith(".png")).toBe(true);
    expect(m.gravadas).toEqual([foto(1), caminho]);
    expect(m.eqsDoUpdate).toContainEqual(["organization_id", ORG]);
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "imovel.photo_added", resourceId: IMOVEL }),
    );
  });
});

describe("PUT /api/v1/imoveis/:id/fotos", () => {
  it("reordenar muda a capa (a primeira)", async () => {
    m.fotos = [foto(1), foto(2), foto(3)];
    const { PUT } = await import("./route");

    const r = await PUT(ordem([foto(3), foto(1), foto(2)]), params);

    expect(r.status).toBe(200);
    expect(m.gravadas?.[0]).toBe(foto(3));
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("caminho que não estava no imóvel: 409, nada gravado", async () => {
    m.fotos = [foto(1)];
    const { PUT } = await import("./route");

    const r = await PUT(ordem([foto(1), foto(9)]), params);

    expect(r.status).toBe(409);
    expect(m.gravadas).toBeNull();
  });
});
