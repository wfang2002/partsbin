/** Read one image representation per clipboard item, without requesting text or HTML. */
export async function clipboardImages(clipboard: Pick<Clipboard, 'read'>): Promise<Blob[]> {
  const images: Blob[] = []
  for (const item of await clipboard.read()) {
    const type = item.types.includes('image/png') ? 'image/png' : item.types.find(t => t.startsWith('image/'))
    if (type) images.push(await item.getType(type))
  }
  return images
}
