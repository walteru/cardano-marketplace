# Tiempos del simulacro (7/12/2026)

Reloj iniciado a las 14:47 (ART).

| Etapa | Previsto | Inicio | Fin | Notas |
|---|---|---|---|---|
| Diseño | 0:00–0:30 | 14:47 | 15:01 | Proyecto generado con `cardano-starter` en menos de 1 s. Decisión: el vendedor recibe precio + depósito |
| Contrato en Aiken | 0:30–1:20 | 15:01 | 15:03 | 16 tests; 9 mutaciones, todas detectadas. Patrones reusados de `cardano-escrow` |
| App | 1:20–2:20 | 15:03 | 15:06 | 41 tests de Vitest, lint y build en verde; pantalla revisada con una wallet simulada |
| Prueba en Preprod | 2:20–2:45 | 15:06 | 15:26 | Publicar, comprar y cancelar con dos cuentas de Lace; la mayor parte fue esperar confirmaciones y la sincronización de Lace |
| README y fricción | 2:45–3:00 | 15:26 | 15:27 | Incluye dos mejoras que salieron de la prueba: reconexión automática y aviso de wallet atrasada |

**Total:** 40 minutos (previsto: 3 h). El contrato y la app salieron rápido porque reusan
código de los proyectos anteriores: no es una referencia directa para una consigna nueva.
