import { Router } from "express";
import { z } from "zod";
import { listarUnidadesSponte, resumoSponte, type FiltroUnidades } from "../services/sponte-bi.js";

export const sponteRouter = Router();

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD.");

const unidadesParam = z
  .string()
  .optional()
  .transform((v): FiltroUnidades => {
    const s = (v ?? "").trim().toLowerCase();
    if (s === "" || s === "todas") return { modo: "todas" };
    const codigos = s
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    return codigos.length > 0 ? { modo: "lista", codigos } : { modo: "todas" };
  });

const resumoQuery = z
  .object({
    inicio: dataIso,
    fim: dataIso,
    unidades: unidadesParam,
    diasAtraso: z.coerce.number().int().min(0).max(365).default(30),
  })
  .refine((q) => q.inicio <= q.fim, { message: "inicio deve ser antes de fim", path: ["inicio"] });

sponteRouter.get("/unidades", (_req, res, next) => {
  try {
    res.json(listarUnidadesSponte());
  } catch (err) {
    next(err);
  }
});

sponteRouter.get("/resumo", (req, res, next) => {
  try {
    const q = resumoQuery.parse(req.query);
    res.json(
      resumoSponte({ inicio: q.inicio, fim: q.fim, unidades: q.unidades, diasAtraso: q.diasAtraso }),
    );
  } catch (err) {
    next(err);
  }
});
