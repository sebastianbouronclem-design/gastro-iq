"""Genera el tapete de escaneo en PDF (tamaño real) y los datos que comparten el móvil y el motor.

  python tools/make-tapete.py

Necesita reportlab y opencv-python-headless (solo para generar; el móvil y el motor no los necesitan).
Los marcadores son AprilTag 36h11 (Universidad de Míchigan, licencia BSD): los leen OpenCV y RealityScan.
La disposición sale de `tapete()`, repetida en apps/server/public/panel/tapete.mjs y en
workers/reconstruction/ia/perfil.py. Las pruebas comprueban que las tres coinciden.
"""
import json
import math
import random
from pathlib import Path

import cv2
import numpy as np
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

RAIZ = Path(__file__).resolve().parent.parent
SALIDA = RAIZ / "apps/carta-lab/tapete"
# ancho, alto, radio libre para el plato, anillo (radio, lado), esquinas (lado, paso), primer identificador
FORMATOS = {"A2": (594, 420, 168, (186, 24), (36, 46), 0), "A3": (420, 297, 113, (126, 20), (27, 35), 200)}
MARGEN = 9
ANILLO = 24


def tapete(formato):
    """Anillo de marcadores alrededor del plato (se ve desde cualquier lado) y otros mayores en los extremos.
    Coordenadas en mm desde el centro, x a la derecha e y hacia abajo del papel."""
    w, h, r, (ra, la), (lado, paso), primero = FORMATOS[formato]
    tags = []
    for k in range(ANILLO):
        a = 2 * math.pi * (k + .5) / ANILLO  # medio paso: ninguno cae en la unión de las dos hojas
        tags.append((primero + k, round(ra * math.cos(a), 2), round(ra * math.sin(a), 2), la))
    nx, ny = int((w - 2 * MARGEN) // paso), int((h - 2 * MARGEN) // paso)
    borde = lado * 5 / 8
    for j in range(ny):
        for i in range(nx):
            x, y = (i - (nx - 1) / 2) * paso, (j - (ny - 1) / 2) * paso
            if math.hypot(max(abs(x) - borde, 0), max(abs(y) - borde, 0)) >= ra + la * .72:
                tags.append((primero + len(tags), x, y, lado))
    return {"ancho": w, "alto": h, "radio": r, "tags": tags}


def bits(numero):
    d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
    img = cv2.aruco.generateImageMarker(d, numero, 8)
    return (np.asarray(img) > 127).astype(int)


def dibujar(c, formato, dx=0.0):
    """dx desplaza el dibujo en mm (para partir el A2 en dos hojas A3)."""
    t = tapete(formato)
    w, h, r = t["ancho"], t["alto"], t["radio"]

    def px(x):
        return (x + w / 2 - dx) * mm

    def py(y):
        return (h / 2 - y) * mm

    # Textura neutra: ayuda a situar las fotos cuando el plato es blanco y liso.
    azar = random.Random(7)
    for _ in range(int(r * r / 26)):
        a, d = azar.uniform(0, 2 * math.pi), r * math.sqrt(azar.random())
        cx, cy, g = d * math.cos(a), d * math.sin(a), azar.choice([.45, .55, .65, .75, .82])
        n, s = azar.randint(3, 6), azar.uniform(1.6, 5.2)
        if d + s > r - 1:
            continue
        p = c.beginPath()
        for k in range(n):
            ang = 2 * math.pi * k / n + azar.uniform(-.4, .4)
            q = s * azar.uniform(.6, 1)
            (p.moveTo if k == 0 else p.lineTo)(px(cx + q * math.cos(ang)), py(cy + q * math.sin(ang)))
        p.close()
        c.setFillGray(g)
        c.drawPath(p, stroke=0, fill=1)
    for diametro in [d for d in (18, 22, 26, 30) if d * 5 <= r - 6]:
        c.setStrokeGray(.25)
        c.setLineWidth(.5)
        c.circle(px(0), py(0), diametro * 5 * mm, stroke=1, fill=0)
        c.setFillGray(1)
        c.rect(px(-9), py(diametro * 5 + 2.2), 18 * mm, 4.6 * mm, stroke=0, fill=1)
        c.setFillGray(.2)
        c.setFont("Helvetica-Bold", 9)
        c.drawCentredString(px(0), py(diametro * 5 + 1.2), f"{diametro} cm")
    # Regla de comprobación, entera en la hoja izquierda: el plato la tapa durante el escaneo.
    o = -58 if formato == "A2" else 0
    c.setFillGray(1)
    c.rect(px(o - 54), py(17), 108 * mm, 34 * mm, stroke=0, fill=1)
    c.setFillGray(0)
    c.setStrokeGray(0)
    c.setLineWidth(1)
    c.line(px(o - 50), py(0), px(o + 50), py(0))
    for k in range(11):
        c.line(px(o - 50 + 10 * k), py(-4 if k % 5 == 0 else -2.5), px(o - 50 + 10 * k), py(0))
    c.setFont("Helvetica-Bold", 12)
    c.drawCentredString(px(o), py(-9), "Mide esta línea: debe medir 10,0 cm")
    c.setFont("Helvetica", 9)
    c.drawCentredString(px(o), py(7), "Imprime al 100 %, sin «ajustar a la página», en papel mate.")
    c.drawCentredString(px(o), py(12), f"Gastro IQ · Tapete {formato} · coloca aquí el plato, centrado")
    # El borde inferior del papel es el frente: la carta abre el plato visto desde ahí.
    f = -100 if formato == "A2" else 0
    c.setFillGray(0)
    c.setFont("Helvetica-Bold", 10)
    c.drawCentredString(px(f), py(h / 2 - 5), "FRENTE DEL PLATO: es lo primero que verá el cliente")
    for numero, x, y, lado in t["tags"]:
        m = lado / 8
        b = bits(numero)
        for j in range(8):
            i = 0
            while i < 8:
                if b[j, i]:
                    i += 1
                    continue
                k = i
                while k < 8 and not b[j, k]:
                    k += 1
                c.setFillGray(0)
                # Un pelo de solape para que no aparezcan rayas blancas entre celdas al imprimir.
                c.rect(px(x - lado / 2 + i * m), py(y - lado / 2 + (j + 1) * m) - .02 * mm, (k - i) * m * mm, m * mm + .04 * mm, stroke=0, fill=1)
                i = k


def pdf(nombre, formato, paginas, tam):
    c = canvas.Canvas(str(SALIDA / nombre), pagesize=(tam[0] * mm, tam[1] * mm), invariant=1)
    c.setTitle(f"Tapete de escaneo Gastro IQ {formato}")
    for dx, nota in paginas:
        dibujar(c, formato, dx)
        if nota:
            c.setStrokeGray(.6)
            c.setLineWidth(.3)
            c.setDash(4, 3)
            borde = tam[0] if dx == 0 else 0
            c.line(borde * mm, 0, borde * mm, tam[1] * mm)
            c.setDash()
        c.showPage()
    c.save()


if __name__ == "__main__":
    SALIDA.mkdir(parents=True, exist_ok=True)
    pdf("tapete-A2.pdf", "A2", [(0, "")], (594, 420))
    pdf("tapete-A2-en-dos-hojas-A3.pdf", "A2", [(0, "izquierda"), (297, "derecha")], (297, 420))
    pdf("tapete-A3.pdf", "A3", [(0, "")], (420, 297))
    datos = {f: tapete(f) for f in FORMATOS}
    codigos = {}
    for t in datos.values():
        for numero, *_ in t["tags"]:
            dentro = bits(numero)[1:7, 1:7].reshape(-1)
            codigos[numero] = "".join(map(str, dentro))
    (SALIDA / "tapete.json").write_text(json.dumps({"formatos": datos, "codigos": codigos}, separators=(",", ":")), encoding="utf-8")
    print({f: len(t["tags"]) for f, t in datos.items()})
