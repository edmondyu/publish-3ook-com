<template>
  <PageContainer>
    <PageHeader :title="$t('bulk_upload.page_title')" />

    <PageBody>
      <!-- Resume Session Alert -->
      <UAlert
        v-if="hasExistingSession && !isProcessing"
        icon="i-heroicons-information-circle"
        color="info"
        variant="soft"
        :title="$t('bulk_upload.existing_session_found')"
        :description="$t('bulk_upload.existing_session_description')"
      >
        <template #actions>
          <div class="flex gap-2">
            <UButton
              :label="$t('bulk_upload.resume_session')"
              color="primary"
              @click="resumeSession"
            />
            <UButton
              :label="$t('bulk_upload.start_new')"
              variant="outline"
              @click="clearAndStartNew"
            />
          </div>
        </template>
      </UAlert>

      <!-- Step 1: CSV Upload -->
      <UCard v-if="currentStep === 'csv'" :ui="{ body: 'space-y-4' }">
        <template #header>
          <h3 class="font-bold">{{ $t('bulk_upload.step1_title') }}</h3>
        </template>

        <UFormField :label="$t('bulk_upload.upload_csv')">
          <UInput
            type="file"
            accept=".csv"
            @change="handleCSVFileChange"
          />
        </UFormField>

        <USeparator :label="$t('bulk_upload.or_divider')" />

        <UFormField :label="$t('bulk_upload.paste_csv')">
          <UTextarea
            v-model="csvInput"
            class="font-mono"
            :placeholder="csvPlaceholder"
            :rows="8"
            :resize="true"
          />
        </UFormField>

        <div class="flex justify-center">
          <UButton
            :label="$t('bulk_upload.parse_csv')"
            size="lg"
            :disabled="!csvInput"
            @click="parseCSV"
          />
        </div>
      </UCard>

      <!-- Validation Errors -->
      <UAlert
        v-if="validationErrors.length > 0"
        icon="i-heroicons-exclamation-triangle"
        color="error"
        variant="soft"
        :title="$t('bulk_upload.validation_errors')"
      >
        <ul class="list-disc pl-4 mt-2">
          <li v-for="(error, index) in validationErrors" :key="index">
            Row {{ error.rowIndex }}: {{ error.field }} - {{ error.message }}
          </li>
        </ul>
      </UAlert>

      <!-- Step 2: File Selection -->
      <UCard v-if="currentStep === 'files'" :ui="{ body: 'space-y-4' }">
        <template #header>
          <h3 class="font-bold">{{ $t('bulk_upload.step2_title') }}</h3>
        </template>

        <p class="text-sm text-gray-600">
          {{ $t('bulk_upload.select_files_description', { count: books.length }) }}
        </p>

        <UFormField :label="$t('bulk_upload.select_files')">
          <UInput
            type="file"
            multiple
            accept="image/*,.pdf,.epub"
            @change="handleFilesChange"
          />
        </UFormField>

        <!-- File Matching Status -->
        <div v-if="selectedFiles.length > 0" class="space-y-2">
          <p class="font-medium">
            {{ $t('bulk_upload.files_selected', { count: selectedFiles.length }) }}
          </p>

          <UTable
            :columns="[
              { accessorKey: 'rowIndex', header: '#' },
              { accessorKey: 'title', header: $t('bulk_upload.book_title') },
              { accessorKey: 'coverStatus', header: $t('bulk_upload.cover') },
              { accessorKey: 'ebookStatus', header: $t('bulk_upload.ebook') },
            ]"
            :data="fileMatchingStatus"
          >
            <template #coverStatus-cell="{ row }">
              <UBadge
                :color="row.original.hasCover ? 'success' : 'error'"
                variant="soft"
              >
                {{ row.original.hasCover ? row.original.coverFilename : $t('bulk_upload.missing') }}
              </UBadge>
            </template>
            <template #ebookStatus-cell="{ row }">
              <UBadge
                :color="row.original.hasEbook ? 'success' : 'error'"
                variant="soft"
              >
                {{ row.original.hasEbook ? row.original.ebookFilename : $t('bulk_upload.missing') }}
              </UBadge>
            </template>
          </UTable>
        </div>

        <div class="flex justify-between">
          <UButton
            :label="$t('bulk_upload.back')"
            variant="outline"
            @click="currentStep = 'csv'"
          />
          <UButton
            :label="$t('bulk_upload.continue')"
            :disabled="unmatchedBooks.length > 0"
            @click="currentStep = 'settings'"
          />
        </div>
      </UCard>

      <!-- Step 3: Edition Settings -->
      <UCard v-if="currentStep === 'settings'" :ui="{ body: 'space-y-4' }">
        <template #header>
          <h3 class="font-bold">{{ $t('bulk_upload.step3_title') }}</h3>
        </template>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <UFormField :label="$t('bulk_upload.edition_name_en')">
            <UInput v-model="editionSettings.nameEn" />
          </UFormField>
          <UFormField :label="$t('bulk_upload.edition_name_zh')">
            <UInput v-model="editionSettings.nameZh" />
          </UFormField>
          <UFormField :label="$t('bulk_upload.edition_description_en')">
            <UInput v-model="editionSettings.descriptionEn" />
          </UFormField>
          <UFormField :label="$t('bulk_upload.edition_description_zh')">
            <UInput v-model="editionSettings.descriptionZh" />
          </UFormField>
        </div>

        <UFormField>
          <div class="flex items-center gap-2">
            <USwitch v-model="editionSettings.isAutoDeliver" />
            <span>{{ $t('bulk_upload.auto_deliver') }}</span>
          </div>
        </UFormField>

        <UFormField>
          <div class="flex items-center gap-2">
            <USwitch v-model="editionSettings.enableDRM" />
            <span>{{ $t('bulk_upload.enable_drm') }}</span>
          </div>
        </UFormField>

        <div class="flex justify-between">
          <UButton
            :label="$t('bulk_upload.back')"
            variant="outline"
            @click="currentStep = 'files'"
          />
          <UButton
            :label="$t('bulk_upload.start_upload')"
            color="primary"
            @click="startProcessing"
          />
        </div>
      </UCard>

      <!-- Step 4: Processing -->
      <UCard v-if="currentStep === 'processing'" :ui="{ body: 'space-y-4' }">
        <template #header>
          <div class="flex justify-between items-center">
            <h3 class="font-bold">{{ $t('bulk_upload.step4_title') }}</h3>
            <div class="flex gap-2">
              <UButton
                v-if="isProcessing && !isPaused"
                :label="$t('bulk_upload.pause')"
                variant="outline"
                @click="pauseProcessing"
              />
              <UButton
                v-if="isPaused"
                :label="$t('bulk_upload.resume')"
                color="primary"
                @click="resumeProcessing"
              />
              <UButton
                v-if="!isProcessing && failedBooks.length > 0"
                :label="$t('bulk_upload.retry_failed')"
                variant="outline"
                @click="retryFailed"
              />
            </div>
          </div>
        </template>

        <!-- Progress Summary -->
        <div class="flex gap-4 text-sm">
          <span>{{ $t('bulk_upload.total') }}: {{ books.length }}</span>
          <span class="text-green-600">{{ $t('bulk_upload.completed') }}: {{ completedBooks.length }}</span>
          <span class="text-red-600">{{ $t('bulk_upload.failed') }}: {{ failedBooks.length }}</span>
          <span class="text-gray-500">{{ $t('bulk_upload.pending') }}: {{ pendingBooks.length }}</span>
        </div>

        <UProgress
          :value="(completedBooks.length / books.length) * 100"
          color="primary"
        />

        <!-- Current Processing Status -->
        <div v-if="currentProcessingBook" class="p-4 bg-gray-50 rounded-lg">
          <p class="font-medium">{{ $t('bulk_upload.currently_processing') }}: {{ currentProcessingBook.title }}</p>
          <p class="text-sm text-gray-600">{{ currentProcessingStep }}</p>
        </div>

        <!-- Books Table -->
        <UTable
          :columns="[
            { accessorKey: 'rowIndex', header: '#' },
            { accessorKey: 'title', header: $t('bulk_upload.book_title') },
            { accessorKey: 'status', header: $t('bulk_upload.status') },
            { accessorKey: 'actions', header: '' },
          ]"
          :data="books"
        >
          <template #status-cell="{ row }">
            <div class="flex items-center gap-2">
              <UBadge
                :color="getStatusColor(row.original.status)"
                variant="soft"
              >
                {{ getStatusLabel(row.original.status) }}
              </UBadge>
              <span v-if="row.original.error" class="text-xs text-red-600">
                {{ row.original.error }}
              </span>
            </div>
          </template>
          <template #actions-cell="{ row }">
            <UButton
              v-if="row.original.classId"
              :to="`/my-books/status/${row.original.classId}`"
              variant="link"
              size="xs"
            >
              {{ $t('bulk_upload.view') }}
            </UButton>
          </template>
        </UTable>

        <!-- Completion Actions -->
        <div v-if="!isProcessing && completedBooks.length === books.length" class="flex justify-center gap-4">
          <UButton
            :label="$t('bulk_upload.view_my_books')"
            to="/my-books"
          />
          <UButton
            :label="$t('bulk_upload.upload_more')"
            variant="outline"
            @click="resetAll"
          />
        </div>
      </UCard>
    </PageBody>
  </PageContainer>
</template>

<script setup lang="ts">
import { parse as csvParse } from 'csv-parse/sync'
import type { BulkUploadBook, BulkUploadValidationError, BulkUploadEditionSettings } from '~/utils/bulk-upload.type'
import { BookUploadStatus, parseCSVRow, validateBook } from '~/utils/bulk-upload.type'
import {
  loadBulkUploadSession,
  clearBulkUploadSession,
  saveBulkUploadSession,
  restoreBooksFromSession,
  DEFAULT_EDITION_SETTINGS
} from '~/utils/bulkUploadSession'

const { t: $t } = useI18n()
const toast = useToast()
const { processBooksSequentially, currentStep: currentProcessingStep, currentBook: currentProcessingBook } = useBulkUpload()
const bulkUploadStore = useBulkUploadStore()

// State
const currentStep = ref<'csv' | 'files' | 'settings' | 'processing'>('csv')
const csvInput = ref('')
const books = ref<BulkUploadBook[]>([])
const validationErrors = ref<BulkUploadValidationError[]>([])
const selectedFiles = ref<File[]>([])
const editionSettings = ref<BulkUploadEditionSettings>({ ...DEFAULT_EDITION_SETTINGS })
const isProcessing = ref(false)
const isPaused = ref(false)

const csvPlaceholder = `book_title,book_description,author_name,author_description,publisher,isbn,publish_date,list_price,tags,cover_image_filename,pdf_filename,epub_filename
"My Book","A great book","John Doe","Author bio","Publisher Co","978-1234567890","2024-01-15",4.99,"fiction,novel",cover.jpg,,book.epub`

// Computed
const hasExistingSession = computed(() => {
  return loadBulkUploadSession() !== null
})

const pendingBooks = computed(() =>
  books.value.filter(b => b.status === BookUploadStatus.PENDING)
)

const completedBooks = computed(() =>
  books.value.filter(b => b.status === BookUploadStatus.COMPLETED)
)

const failedBooks = computed(() =>
  books.value.filter(b => b.status === BookUploadStatus.FAILED)
)

const unmatchedBooks = computed(() =>
  books.value.filter(b => !b.coverFile || (!b.pdfFile && !b.epubFile))
)

const fileMatchingStatus = computed(() =>
  books.value.map(book => ({
    rowIndex: book.rowIndex,
    title: book.title,
    hasCover: !!book.coverFile,
    coverFilename: book.coverImageFilename,
    hasEbook: !!book.pdfFile || !!book.epubFile,
    ebookFilename: book.epubFilename || book.pdfFilename
  }))
)

// SEO
useSeoMeta({
  title: 'Bulk Upload Books',
  ogTitle: 'Bulk Upload Books'
})

// Methods
function handleCSVFileChange (event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) { return }

  const reader = new FileReader()
  reader.onload = (e) => {
    csvInput.value = e.target?.result as string
  }
  reader.readAsText(file)
}

function parseCSV () {
  validationErrors.value = []

  try {
    const records = csvParse(csvInput.value, {
      columns: true,
      skip_empty_lines: true,
      trim: true
    })

    const parsedBooks: BulkUploadBook[] = []
    const allErrors: BulkUploadValidationError[] = []

    records.forEach((row: any, index: number) => {
      const book = parseCSVRow(row, index + 1)
      const errors = validateBook(book)

      if (errors.length > 0) {
        allErrors.push(...errors)
      }

      parsedBooks.push(book)
    })

    if (allErrors.length > 0) {
      validationErrors.value = allErrors
      return
    }

    books.value = parsedBooks
    currentStep.value = 'files'

    toast.add({
      icon: 'i-heroicons-check-circle',
      title: $t('bulk_upload.csv_parsed_success', { count: parsedBooks.length }),
      color: 'success'
    })
  } catch (error: any) {
    toast.add({
      icon: 'i-heroicons-exclamation-circle',
      title: $t('bulk_upload.csv_parse_error'),
      description: error.message,
      color: 'error'
    })
  }
}

function handleFilesChange (event: Event) {
  const target = event.target as HTMLInputElement
  const files = Array.from(target.files || [])
  selectedFiles.value = files

  // Match files to books
  const fileMap = new Map<string, File>()
  files.forEach((file) => {
    fileMap.set(file.name.toLowerCase(), file)
  })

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
  })
}

async function startProcessing () {
  currentStep.value = 'processing'
  isProcessing.value = true
  isPaused.value = false

  // Save session
  saveBulkUploadSession(books.value, 0, editionSettings.value)

  await processBooksSequentially(books.value, editionSettings.value, {
    onStatusChange: (bookId, status, error) => {
      const book = books.value.find(b => b.id === bookId)
      if (book) {
        book.status = status
        if (error) { book.error = error }
        saveBulkUploadSession(books.value, 0, editionSettings.value)
      }
    },
    onProgress: (bookId, updates) => {
      const book = books.value.find(b => b.id === bookId)
      if (book) {
        Object.assign(book, updates)
        saveBulkUploadSession(books.value, 0, editionSettings.value)
      }
    },
    onError: (bookId, error) => {
      toast.add({
        icon: 'i-heroicons-exclamation-circle',
        title: $t('bulk_upload.book_failed'),
        description: error,
        color: 'error',
        duration: 5000
      })
    },
    onBookComplete: (book, success) => {
      if (success) {
        toast.add({
          icon: 'i-heroicons-check-circle',
          title: $t('bulk_upload.book_completed', { title: book.title }),
          color: 'success',
          duration: 3000
        })
      }
    },
    shouldContinue: () => !isPaused.value
  })

  isProcessing.value = false

  if (completedBooks.value.length === books.value.length) {
    clearBulkUploadSession()
    toast.add({
      icon: 'i-heroicons-check-circle',
      title: $t('bulk_upload.all_completed'),
      color: 'success'
    })
  }
}

function pauseProcessing () {
  isPaused.value = true
}

function resumeProcessing () {
  isPaused.value = false
  startProcessing()
}

function retryFailed () {
  books.value.forEach((book) => {
    if (book.status === BookUploadStatus.FAILED) {
      book.status = BookUploadStatus.PENDING
      book.error = undefined
    }
  })
  startProcessing()
}

function resumeSession () {
  const session = loadBulkUploadSession()
  if (!session) { return }

  books.value = restoreBooksFromSession(session)
  editionSettings.value = session.editionSettings

  // If all books need files, go to files step
  const needsFiles = books.value.some(b => !b.coverFile || (!b.pdfFile && !b.epubFile))
  if (needsFiles) {
    currentStep.value = 'files'
  } else {
    currentStep.value = 'processing'
  }
}

function clearAndStartNew () {
  clearBulkUploadSession()
  resetAll()
}

function resetAll () {
  books.value = []
  validationErrors.value = []
  selectedFiles.value = []
  csvInput.value = ''
  editionSettings.value = { ...DEFAULT_EDITION_SETTINGS }
  currentStep.value = 'csv'
  isProcessing.value = false
  isPaused.value = false
}

function getStatusColor (status: BookUploadStatus): string {
  switch (status) {
    case BookUploadStatus.COMPLETED:
      return 'success'
    case BookUploadStatus.FAILED:
      return 'error'
    case BookUploadStatus.PENDING:
      return 'neutral'
    default:
      return 'info'
  }
}

function getStatusLabel (status: BookUploadStatus): string {
  return $t(`bulk_upload.status_${status}`)
}
</script>
