import type {
  BulkUploadBook,
  BulkUploadEditionSettings,
  BulkUploadCSVRow,
  BulkUploadValidationError
} from '~/utils/bulk-upload.type'
import {
  BookUploadStatus,
  parseCSVRow,
  validateBook
} from '~/utils/bulk-upload.type'
import {
  saveBulkUploadSession,
  loadBulkUploadSession,
  clearBulkUploadSession,
  updateBookInSession,
  restoreBooksFromSession,
  DEFAULT_EDITION_SETTINGS
} from '~/utils/bulkUploadSession'

export const useBulkUploadStore = defineStore('bulk-upload', () => {
  const books = ref<BulkUploadBook[]>([])
  const currentIndex = ref(-1)
  const isProcessing = ref(false)
  const isPaused = ref(false)
  const sessionId = ref<string>('')
  const editionSettings = ref<BulkUploadEditionSettings>({ ...DEFAULT_EDITION_SETTINGS })

  const pendingBooks = computed(() =>
    books.value.filter(b => b.status === BookUploadStatus.PENDING)
  )

  const completedBooks = computed(() =>
    books.value.filter(b => b.status === BookUploadStatus.COMPLETED)
  )

  const failedBooks = computed(() =>
    books.value.filter(b => b.status === BookUploadStatus.FAILED)
  )

  const inProgressBook = computed(() =>
    books.value.find(b =>
      b.status !== BookUploadStatus.PENDING &&
      b.status !== BookUploadStatus.COMPLETED &&
      b.status !== BookUploadStatus.FAILED
    )
  )

  const progress = computed(() => ({
    total: books.value.length,
    completed: completedBooks.value.length,
    failed: failedBooks.value.length,
    pending: pendingBooks.value.length
  }))

  const hasExistingSession = computed(() => {
    const session = loadBulkUploadSession()
    return session !== null
  })

  function parseCSV (csvContent: string): { books: BulkUploadBook[]; errors: BulkUploadValidationError[] } {
    const { parse } = require('csv-parse/sync')

    let records: BulkUploadCSVRow[]
    try {
      records = parse(csvContent, {
        columns: true,
        skip_empty_lines: true,
        trim: true
      })
    } catch (e: any) {
      return {
        books: [],
        errors: [{ rowIndex: 0, field: 'csv', message: `CSV parsing error: ${e.message}` }]
      }
    }

    const parsedBooks: BulkUploadBook[] = []
    const allErrors: BulkUploadValidationError[] = []

    records.forEach((row, index) => {
      const book = parseCSVRow(row, index + 1)
      const errors = validateBook(book)

      if (errors.length > 0) {
        allErrors.push(...errors)
      }

      parsedBooks.push(book)
    })

    return { books: parsedBooks, errors: allErrors }
  }

  function setBooks (newBooks: BulkUploadBook[]) {
    books.value = newBooks
    sessionId.value = crypto.randomUUID()
    saveSession()
  }

  function setEditionSettings (settings: BulkUploadEditionSettings) {
    editionSettings.value = settings
    saveSession()
  }

  function matchFilesToBooks (files: File[]) {
    const fileMap = new Map<string, File>()
    files.forEach((file) => {
      fileMap.set(file.name.toLowerCase(), file)
    })

    const unmatchedBooks: BulkUploadBook[] = []

    books.value.forEach((book) => {
      // Match cover image
      const coverFile = fileMap.get(book.coverImageFilename.toLowerCase())
      if (coverFile) {
        book.coverFile = coverFile
      }

      // Match PDF
      if (book.pdfFilename) {
        const pdfFile = fileMap.get(book.pdfFilename.toLowerCase())
        if (pdfFile) {
          book.pdfFile = pdfFile
        }
      }

      // Match EPUB
      if (book.epubFilename) {
        const epubFile = fileMap.get(book.epubFilename.toLowerCase())
        if (epubFile) {
          book.epubFile = epubFile
        }
      }

      // Check if all required files are matched
      const hasCover = !!book.coverFile
      const hasEbook = !!book.pdfFile || !!book.epubFile

      if (!hasCover || !hasEbook) {
        unmatchedBooks.push(book)
      }
    })

    return unmatchedBooks
  }

  function updateBookStatus (bookId: string, status: BookUploadStatus, error?: string) {
    const book = books.value.find(b => b.id === bookId)
    if (book) {
      book.status = status
      book.error = error
      updateBookInSession(bookId, { status, error })
    }
  }

  function updateBookProgress (
    bookId: string,
    updates: Partial<Pick<BulkUploadBook, 'coverArweaveId' | 'coverIpfsHash' | 'bookArweaveId' | 'bookArweaveKey' | 'bookIpfsHash' | 'classId' | 'mintTxHash'>>
  ) {
    const book = books.value.find(b => b.id === bookId)
    if (book) {
      Object.assign(book, updates)
      updateBookInSession(bookId, updates)
    }
  }

  function startProcessing () {
    isProcessing.value = true
    isPaused.value = false
  }

  function pauseProcessing () {
    isPaused.value = true
  }

  function resumeProcessing () {
    isPaused.value = false
  }

  function stopProcessing () {
    isProcessing.value = false
    isPaused.value = false
  }

  function setCurrentIndex (index: number) {
    currentIndex.value = index
    saveSession()
  }

  function saveSession () {
    saveBulkUploadSession(books.value, currentIndex.value, editionSettings.value, sessionId.value)
  }

  function restoreSession (): boolean {
    const session = loadBulkUploadSession()
    if (!session) { return false }

    sessionId.value = session.sessionId
    books.value = restoreBooksFromSession(session)
    currentIndex.value = session.currentIndex
    editionSettings.value = session.editionSettings

    return true
  }

  function clearSession () {
    books.value = []
    currentIndex.value = -1
    isProcessing.value = false
    isPaused.value = false
    sessionId.value = ''
    editionSettings.value = { ...DEFAULT_EDITION_SETTINGS }
    clearBulkUploadSession()
  }

  function getNextPendingBook (): BulkUploadBook | undefined {
    return books.value.find(
      b => b.status === BookUploadStatus.PENDING ||
           (b.status === BookUploadStatus.FAILED && b.error)
    )
  }

  function retryFailedBooks () {
    books.value.forEach((book) => {
      if (book.status === BookUploadStatus.FAILED) {
        book.status = BookUploadStatus.PENDING
        book.error = undefined
      }
    })
    saveSession()
  }

  return {
    // State
    books,
    currentIndex,
    isProcessing,
    isPaused,
    sessionId,
    editionSettings,

    // Computed
    pendingBooks,
    completedBooks,
    failedBooks,
    inProgressBook,
    progress,
    hasExistingSession,

    // Actions
    parseCSV,
    setBooks,
    setEditionSettings,
    matchFilesToBooks,
    updateBookStatus,
    updateBookProgress,
    startProcessing,
    pauseProcessing,
    resumeProcessing,
    stopProcessing,
    setCurrentIndex,
    saveSession,
    restoreSession,
    clearSession,
    getNextPendingBook,
    retryFailedBooks
  }
})
