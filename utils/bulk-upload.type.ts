export enum BookUploadStatus {
  PENDING = 'pending',
  UPLOADING_FILES = 'uploading',
  FILES_UPLOADED = 'files_uploaded',
  CREATING_NFT = 'creating_nft',
  NFT_CREATED = 'nft_created',
  MINTING = 'minting',
  MINTED = 'minted',
  LISTING = 'listing',
  COMPLETED = 'completed',
  FAILED = 'failed'
}

export interface BulkUploadCSVRow {
  book_title: string
  book_description: string
  author_name: string
  author_description?: string
  publisher: string
  isbn?: string
  publish_date?: string
  list_price: string
  tags?: string
  cover_image_filename: string
  pdf_filename?: string
  epub_filename?: string
}

export interface BulkUploadBook {
  id: string
  rowIndex: number
  // CSV fields
  title: string
  description: string
  authorName: string
  authorDescription?: string
  publisher: string
  isbn?: string
  publishDate?: string
  listPrice: number
  tags: string[]
  coverImageFilename: string
  pdfFilename?: string
  epubFilename?: string
  // Runtime state
  status: BookUploadStatus
  error?: string
  // File references (for matching)
  coverFile?: File
  pdfFile?: File
  epubFile?: File
  // Progress tracking (persisted for resume)
  coverArweaveId?: string
  coverIpfsHash?: string
  bookArweaveId?: string
  bookArweaveKey?: string
  bookIpfsHash?: string
  classId?: string
  mintTxHash?: string
}

export interface BulkUploadEditionSettings {
  nameEn: string
  nameZh: string
  descriptionEn: string
  descriptionZh: string
  isAutoDeliver: boolean
  enableDRM: boolean
}

export interface BulkUploadSession {
  sessionId: string
  createdAt: string
  books: SerializedBulkUploadBook[]
  currentIndex: number
  editionSettings: BulkUploadEditionSettings
}

export interface SerializedBulkUploadBook {
  id: string
  rowIndex: number
  title: string
  description: string
  authorName: string
  authorDescription?: string
  publisher: string
  isbn?: string
  publishDate?: string
  listPrice: number
  tags: string[]
  coverImageFilename: string
  pdfFilename?: string
  epubFilename?: string
  status: BookUploadStatus
  error?: string
  // Progress tracking
  coverArweaveId?: string
  coverIpfsHash?: string
  bookArweaveId?: string
  bookArweaveKey?: string
  bookIpfsHash?: string
  classId?: string
  mintTxHash?: string
}

export interface BulkUploadValidationError {
  rowIndex: number
  field: string
  message: string
}

export function parseCSVRow (row: BulkUploadCSVRow, rowIndex: number): BulkUploadBook {
  const tags = row.tags
    ? row.tags.split(',').map(t => t.trim()).filter(Boolean)
    : []

  const listPrice = parseFloat(row.list_price)

  return {
    id: crypto.randomUUID(),
    rowIndex,
    title: row.book_title?.trim() || '',
    description: row.book_description?.trim() || '',
    authorName: row.author_name?.trim() || '',
    authorDescription: row.author_description?.trim(),
    publisher: row.publisher?.trim() || '',
    isbn: row.isbn?.trim(),
    publishDate: row.publish_date?.trim(),
    listPrice: isNaN(listPrice) ? 0 : listPrice,
    tags,
    coverImageFilename: row.cover_image_filename?.trim() || '',
    pdfFilename: row.pdf_filename?.trim() || undefined,
    epubFilename: row.epub_filename?.trim() || undefined,
    status: BookUploadStatus.PENDING
  }
}

export function validateBook (book: BulkUploadBook): BulkUploadValidationError[] {
  const errors: BulkUploadValidationError[] = []
  const { rowIndex } = book

  if (!book.title) {
    errors.push({ rowIndex, field: 'book_title', message: 'Book title is required' })
  }

  if (!book.description) {
    errors.push({ rowIndex, field: 'book_description', message: 'Book description is required' })
  }

  if (!book.authorName) {
    errors.push({ rowIndex, field: 'author_name', message: 'Author name is required' })
  }

  if (!book.publisher) {
    errors.push({ rowIndex, field: 'publisher', message: 'Publisher is required' })
  }

  if (book.listPrice < 0 || book.listPrice > 99.99) {
    errors.push({ rowIndex, field: 'list_price', message: 'Price must be between 0 and 99.99' })
  }

  if (!book.coverImageFilename) {
    errors.push({ rowIndex, field: 'cover_image_filename', message: 'Cover image filename is required' })
  }

  if (!book.pdfFilename && !book.epubFilename) {
    errors.push({ rowIndex, field: 'pdf_filename/epub_filename', message: 'At least one ebook file (PDF or EPUB) is required' })
  }

  return errors
}

export function serializeBook (book: BulkUploadBook): SerializedBulkUploadBook {
  return {
    id: book.id,
    rowIndex: book.rowIndex,
    title: book.title,
    description: book.description,
    authorName: book.authorName,
    authorDescription: book.authorDescription,
    publisher: book.publisher,
    isbn: book.isbn,
    publishDate: book.publishDate,
    listPrice: book.listPrice,
    tags: book.tags,
    coverImageFilename: book.coverImageFilename,
    pdfFilename: book.pdfFilename,
    epubFilename: book.epubFilename,
    status: book.status,
    error: book.error,
    coverArweaveId: book.coverArweaveId,
    coverIpfsHash: book.coverIpfsHash,
    bookArweaveId: book.bookArweaveId,
    bookArweaveKey: book.bookArweaveKey,
    bookIpfsHash: book.bookIpfsHash,
    classId: book.classId,
    mintTxHash: book.mintTxHash
  }
}

export function deserializeBook (serialized: SerializedBulkUploadBook): BulkUploadBook {
  return {
    ...serialized,
    coverFile: undefined,
    pdfFile: undefined,
    epubFile: undefined
  }
}
