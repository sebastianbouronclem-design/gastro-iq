// Muestra quién responde de los datos, si la administración ya lo ha rellenado.
const info = await fetch('/api/legal').then((r) => r.json()).catch(() => null);
if (info?.name && info.contact) {
  const link = document.createElement('a');
  link.href = `mailto:${info.contact}`;
  link.textContent = info.contact;
  document.getElementById('responsable').replaceChildren([info.name, info.doc && `RUC/NIF ${info.doc}`, info.address].filter(Boolean).join(', '), '. Contacto: ', link, '.');
}
