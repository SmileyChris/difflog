/** QR codes. Both libraries are bundled, and only loaded when someone uses them. */

/** Draw `text` as a QR code image, as a data URL */
export async function qrDataUrl(text: string, cellSize: number): Promise<string> {
	const { default: qrcode } = await import('qrcode-generator');
	const qr = qrcode(0, 'M');
	qr.addData(text);
	qr.make();
	return qr.createDataURL(cellSize, 4);
}

/** Load the scanner: returns a function that finds the text of a QR code in an image, if any */
export async function loadQrScanner(): Promise<(image: ImageData) => string | null> {
	const { default: jsQR } = await import('jsqr');
	return (image) => jsQR(image.data, image.width, image.height)?.data ?? null;
}
