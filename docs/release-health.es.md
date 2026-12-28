# Salud de las versiones

[English](release-health.md)

En **Estabilidad → Versiones**, el dashboard compara las versiones de cada app por plataforma: adopción, sesiones y usuarios sin fallos, el cambio frente a la versión anterior, las incidencias nuevas y los compradores afectados. Para ver dos de ellas una junto a otra, con velocidad, conversión y compras, [compáralas](release-comparison.es.md). Los miembros y tokens de API con el permiso `read` obtienen los mismos datos:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/release-health?days=30"
```

## Definiciones

| Cifra                 | Cómo se calcula                                                                                                                                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Atribución            | Las sesiones, errores y fallos cuentan para la `appVersion` y la plataforma con que llegaron: un fallo pertenece a la compilación que lo produjo, no a la versión que el usuario usa hoy.                                                                 |
| Adopción              | Porcentaje de usuarios de una plataforma cuya última sesión del periodo usó esta versión. Cada plataforma suma el 100 %.                                                                                                                                  |
| Sesiones sin fallos   | Sesiones sin un informe fatal vinculado, sobre todas las sesiones de la versión.                                                                                                                                                                          |
| Usuarios sin fallos   | Usuarios sin una sesión con fallo, sobre todos los usuarios de la versión.                                                                                                                                                                                |
| Fatales sin sesión    | Informes fatales sin sesión (como los que se envían con la analítica desactivada), o cuya sesión nunca llegó al servidor. Los fallos nativos recogidos en el siguiente arranque se separan a propósito. Se cuentan aparte, nunca en las tasas sin fallos. |
| Regresión             | Sesiones sin fallos al menos 0,5 puntos por debajo de la versión anterior más cercana con 30 sesiones o más, ambas con 30 sesiones o más y significativa al 95 % (prueba z de dos proporciones).                                                          |
| Incidencias nuevas    | Incidencias vistas por primera vez en esta versión durante el periodo.                                                                                                                                                                                    |
| Compradores afectados | Usuarios con una compra pagada en producción que tuvieron una sesión con fallo o un informe fatal, con o sin sesión, en esa versión.                                                                                                                      |

Las sesiones sin versión aparecen como **Desconocida** y nunca se evalúan. Las cifras de cobertura indican cuántas sesiones traen versión y cuántos informes fatales están vinculados a una sesión, para saber cuándo una tasa se apoya en datos parciales.
