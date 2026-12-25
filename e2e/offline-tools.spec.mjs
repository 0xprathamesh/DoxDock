import { test, expect } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { readFile } from 'node:fs/promises'

const image = 'e2e/fixtures/gradient-64.png'

async function offline(page) {
  test.setTimeout(90000)
  await page.goto('/')
  const origin = new URL(page.url()).origin
  const external = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.protocol.startsWith('http') && url.origin !== origin) external.push(request.url())
  })
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.context().setOffline(true)
  await page.reload()
  return external
}

async function open(page, id, files) {
  const { default: meta } = await import('../src/operations/' + id + '/meta.js')
  // Open from Home so the previous tool's file input is unmounted before choosing a file.
  await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click()
  const main = page.getByRole('main')
  await main.getByText(meta.name, { exact: true }).click()
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(meta.name)
  if (files) await main.locator('input[type=file]').setInputFiles(files)
  return main
}

async function download(page, name) {
  const pending = page.waitForEvent('download')
  await page.getByRole('main').getByRole('button', { name }).click()
  return readFile(await (await pending).path())
}

test('image editors export the requested dimensions offline', async ({ page }) => {
  const external = await offline(page)
  for (const [id, width, height] of [
    ['image-border', 96, 96],
    ['round-crop', 64, 64],
    ['meme-generator', 64, 64],
    ['social-resizer', 1080, 1080],
    ['placeholder-image', 800, 600],
    ['duotone', 64, 64],
    ['pencil-sketch', 64, 64],
    ['stitch-images', 64, 136],
  ]) {
    const main = await open(
      page,
      id,
      id === 'placeholder-image' ? null : id === 'stitch-images' ? [image, image] : image,
    )
    if (id === 'meme-generator') await main.getByLabel('Top caption').fill('Test')
    if (id === 'stitch-images')
      await main
        .getByRole('button', { name: /Move .* down/ })
        .first()
        .click()
    const result = main.getByRole('img', { name: /\.png$/ })
    await expect(result).toBeVisible()
    await expect(result).toHaveJSProperty('naturalWidth', width)
    await expect(result).toHaveJSProperty('naturalHeight', height)
    if (id === 'round-crop') {
      const alpha = await result.evaluate((img) => {
        const ctx = img.ownerDocument.createElement('canvas').getContext('2d')
        ctx.drawImage(img, 0, 0)
        return ctx.getImageData(0, 0, 1, 1).data[3]
      })
      expect(alpha).toBe(0)
    }
  }
  expect(external).toEqual([])
})

test('image utilities and barcodes run from cache', async ({ page }) => {
  const external = await offline(page)
  let main = await open(page, 'image-to-base64', image)
  await main.getByRole('button', { name: 'Decode image' }).click()
  expect(await download(page, /Download image.png/)).toEqual(await readFile(image))
  main = await open(page, 'exif-viewer', image)
  await expect(main.getByText(/No EXIF metadata/)).toBeVisible()
  main = await open(page, 'ascii-art', image)
  await main.getByRole('button', { name: 'Create ASCII art' }).click()
  expect((await download(page, /Download .txt/)).toString().split('\n')[0]).toHaveLength(80)
  main = await open(page, 'color-eyedropper', image)
  await main.getByLabel(/Pick a pixel/).press('ArrowRight')
  await expect(main.getByText(/X 33 · Y 32/)).toBeVisible()
  await main.getByRole('button', { name: 'Save swatch' }).click()
  await expect(main.getByText(/Saved swatches/)).toBeVisible()
  main = await open(page, 'barcode-generator')
  await main.getByLabel('Barcode text').fill('ABC123')
  await main.getByRole('button', { name: 'Generate barcode' }).click()
  expect((await download(page, /Download SVG/)).toString()).toContain('ABC123')
  await main.getByRole('combobox').selectOption('EAN13')
  await main.getByLabel('12 or 13 digits').fill('400638133393')
  await main.getByRole('button', { name: 'Generate barcode' }).click()
  expect((await download(page, /Download PNG/)).readUInt32BE(0)).toBe(0x89504e47)
  expect(external).toEqual([])
})

test('PDF and text operations process local documents offline', async ({ page }) => {
  const external = await offline(page)
  const source = await PDFDocument.create()
  source.addPage([300, 400]).drawText('First page', { x: 30, y: 100 })
  source.addPage([400, 200]).drawText('Second page', { x: 30, y: 100 })
  const file = { name: 'sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await source.save()) }
  let main = await open(page, 'pdf-inspector', file)
  await expect(main.getByText(/300 × 400 pt/)).toBeVisible()
  for (const [id, action, widths] of [
    ['reverse-pdf', 'Reverse pages', [400, 300]],
    ['insert-blank-pages', 'Insert blank pages', [300, 400, 400]],
    ['pdf-margins', 'Add margins', [300, 400]],
  ]) {
    main = await open(page, id, file)
    await main.getByRole('button', { name: action }).click()
    const pdf = await PDFDocument.load(await download(page, /Download PDF/))
    expect(pdf.getPages().map((p) => p.getWidth())).toEqual(widths)
  }
  main = await open(page, 'pdf-to-tall-image', file)
  await main.getByRole('button', { name: 'Create tall PNG' }).click()
  await expect(main.getByRole('img', { name: 'sample-tall.png' })).toHaveJSProperty('naturalHeight', 608)
  main = await open(page, 'word-counter', file)
  await expect(main.locator('dd').first()).toHaveText('4')
  await main.getByRole('textbox').fill('two words')
  await expect(main.locator('dd').first()).toHaveText('2')
  main = await open(page, 'text-to-pdf')
  await main.getByRole('textbox').fill('Hello world\nनमस्ते')
  await main.getByRole('button', { name: 'Create PDF' }).click()
  expect((await PDFDocument.load(await download(page, /Download PDF/))).getPageCount()).toBe(1)
  expect(external).toEqual([])
})
