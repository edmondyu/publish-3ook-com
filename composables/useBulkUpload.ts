import { useWriteContract, useSendTransaction } from '@wagmi/vue'
import { parseEther } from 'viem'
import type { BulkUploadBook, BulkUploadEditionSettings } from '~/utils/bulk-upload.type'
import { BookUploadStatus } from '~/utils/bulk-upload.type'
import { LIKE_NFT_ABI, LIKE_NFT_CLASS_ABI } from '~/contracts/likeNFT'
import { DEFAULT_MAX_SUPPLY, NFT_DEFAULT_MINT_AMOUNT } from '~/constant'
import { estimateBundlrFilePrice, uploadSingleFileToBundlr } from '~/utils/arweave'
import { formatISCNTxPayload } from '~/utils/iscn'
import { encryptDataWithAES } from '~/utils/encryption'
import { getApiEndpoints } from '~/constant/api'

interface ProcessingCallbacks {
  onStatusChange?: (bookId: string, status: BookUploadStatus, message?: string) => void
  onProgress?: (bookId: string, updates: Partial<BulkUploadBook>) => void
  onError?: (bookId: string, error: string) => void
}

export function useBulkUpload () {
  const walletStore = useWalletStore()
  const bookstoreApiStore = useBookstoreApiStore()
  const { wallet, signer } = storeToRefs(walletStore)
  const { token } = storeToRefs(bookstoreApiStore)
  const { validateWalletConsistency } = walletStore
  const { newBookListing } = bookstoreApiStore
  const {
    checkAndGrantMinter,
    assertSufficientBalanceForTransaction,
    assertSufficientBalanceForTransfer,
    waitForTransactionReceipt
  } = useNFTContractWriter()
  const { getClassCurrentTokenId, getClassMetadata } = useNFTContractReader()
  const { writeContractAsync } = useWriteContract()
  const { sendTransactionAsync } = useSendTransaction()
  const {
    LIKE_NFT_CONTRACT_ADDRESS,
    LIKE_EVM_NFT_TARGET_ADDRESS,
    ARWEAVE_ENDPOINT,
    BOOK3_URL
  } = useRuntimeConfig().public

  const isProcessing = ref(false)
  const currentBook = ref<BulkUploadBook | null>(null)
  const currentStep = ref('')

  async function processBook (
    book: BulkUploadBook,
    editionSettings: BulkUploadEditionSettings,
    callbacks: ProcessingCallbacks = {}
  ): Promise<boolean> {
    const { onStatusChange, onProgress, onError } = callbacks

    try {
      isProcessing.value = true
      currentBook.value = book

      // Ensure wallet is connected
      await validateWalletConsistency()
      if (!wallet.value || !signer.value) {
        throw new Error('Wallet not connected')
      }

      // Step 1: Upload files to Arweave
      if (!book.coverArweaveId || !book.bookArweaveId) {
        onStatusChange?.(book.id, BookUploadStatus.UPLOADING_FILES)
        await uploadFilesToArweave(book, editionSettings.enableDRM, callbacks)
      }

      // Step 2: Create NFT class (ISCN registration)
      if (!book.classId) {
        onStatusChange?.(book.id, BookUploadStatus.CREATING_NFT)
        await createNFTClass(book, callbacks)
      }

      // Step 3: Mint NFT
      onStatusChange?.(book.id, BookUploadStatus.MINTING)
      await mintNFT(book, callbacks)

      // Step 4: Create book listing
      onStatusChange?.(book.id, BookUploadStatus.LISTING)
      await createBookListing(book, editionSettings, callbacks)

      onStatusChange?.(book.id, BookUploadStatus.COMPLETED)
      return true
    } catch (error: any) {
      const errorMessage = error?.message || error?.toString() || 'Unknown error'
      onError?.(book.id, errorMessage)
      onStatusChange?.(book.id, BookUploadStatus.FAILED, errorMessage)
      return false
    } finally {
      isProcessing.value = false
      currentBook.value = null
      currentStep.value = ''
    }
  }

  async function uploadFilesToArweave (
    book: BulkUploadBook,
    enableDRM: boolean,
    callbacks: ProcessingCallbacks
  ): Promise<void> {
    const { onProgress } = callbacks

    // Upload cover image
    if (!book.coverArweaveId && book.coverFile) {
      currentStep.value = 'Uploading cover image...'
      const coverResult = await uploadFileToArweave(book.coverFile, false)
      book.coverArweaveId = coverResult.arweaveId
      book.coverIpfsHash = coverResult.ipfsHash
      onProgress?.(book.id, {
        coverArweaveId: coverResult.arweaveId,
        coverIpfsHash: coverResult.ipfsHash
      })
    }

    // Upload ebook file (prefer EPUB, fall back to PDF)
    if (!book.bookArweaveId) {
      const ebookFile = book.epubFile || book.pdfFile
      if (!ebookFile) {
        throw new Error('No ebook file found')
      }

      currentStep.value = 'Uploading ebook file...'
      const bookResult = await uploadFileToArweave(ebookFile, enableDRM)
      book.bookArweaveId = bookResult.arweaveId
      book.bookArweaveKey = bookResult.arweaveKey
      book.bookIpfsHash = bookResult.ipfsHash
      onProgress?.(book.id, {
        bookArweaveId: bookResult.arweaveId,
        bookArweaveKey: bookResult.arweaveKey,
        bookIpfsHash: bookResult.ipfsHash
      })
    }
  }

  async function uploadFileToArweave (
    file: File,
    encrypt: boolean
  ): Promise<{ arweaveId: string; arweaveLink: string; arweaveKey?: string; ipfsHash: string }> {
    // Calculate IPFS hash
    const arrayBuffer = await file.arrayBuffer()
    let buffer = Buffer.from(arrayBuffer)
    let ipfsHash = await calculateIPFSHash(buffer) || ''
    let key: string | undefined

    // Encrypt if needed
    if (encrypt) {
      const { rawEncryptedKeyAsBase64, combinedArrayBuffer } = await encryptDataWithAES({ data: arrayBuffer })
      buffer = Buffer.from(combinedArrayBuffer)
      ipfsHash = await calculateIPFSHash(buffer) || ''
      key = rawEncryptedKeyAsBase64
    }

    // Estimate fee
    const priceResult: any = await estimateBundlrFilePrice({
      fileSize: buffer.length,
      ipfsHash: encrypt ? undefined : ipfsHash
    })

    const { evmAddress, arweaveId: existingArweaveId, ETH } = priceResult

    // If file already exists on Arweave, return immediately
    if (existingArweaveId) {
      return {
        arweaveId: existingArweaveId,
        arweaveLink: `${ARWEAVE_ENDPOINT}/${existingArweaveId}`,
        arweaveKey: key,
        ipfsHash
      }
    }

    // Send fee transaction
    if (!ETH || !evmAddress) {
      throw new Error('Failed to get Arweave fee estimate')
    }

    const memo = JSON.stringify({
      ipfs: ipfsHash,
      fileSize: buffer.length
    })

    await assertSufficientBalanceForTransfer({
      wallet: wallet.value!,
      to: evmAddress as `0x${string}`,
      value: parseEther(ETH),
      data: `0x${Buffer.from(memo, 'utf-8').toString('hex')}` as `0x${string}`
    })

    const txHash = await sendTransactionAsync({
      to: evmAddress as `0x${string}`,
      value: parseEther(ETH),
      data: `0x${Buffer.from(memo, 'utf-8').toString('hex')}`
    })

    const receipt = await waitForTransactionReceipt({ hash: txHash })
    if (!receipt || receipt.status !== 'success') {
      throw new Error('Arweave fee transaction failed')
    }

    // Upload to Arweave
    const { arweaveId, arweaveLink } = await uploadSingleFileToBundlr(buffer, {
      fileSize: buffer.length,
      ipfsHash,
      fileType: file.type,
      txHash,
      token: token.value,
      key
    })

    if (!arweaveId) {
      throw new Error('Failed to upload file to Arweave')
    }

    return { arweaveId, arweaveLink, arweaveKey: key, ipfsHash }
  }

  async function createNFTClass (
    book: BulkUploadBook,
    callbacks: ProcessingCallbacks
  ): Promise<void> {
    const { onProgress } = callbacks
    currentStep.value = 'Creating NFT class...'

    const apiEndpoints = getApiEndpoints()

    // Build ISCN form data
    const ebookFile = book.epubFile || book.pdfFile
    const fileType = book.epubFile ? 'epub' : 'pdf'
    const arweaveLink = book.bookArweaveKey
      ? `${apiEndpoints.API_GET_ARWEAVE_V2_LINK}/${book.bookArweaveId}?key=${book.bookArweaveKey}`
      : `ar://${book.bookArweaveId}`

    const iscnFormData = ref({
      type: 'Book',
      title: book.title,
      description: book.description,
      alternativeHeadline: '',
      isbn: book.isbn || '',
      publisher: book.publisher,
      publicationDate: book.publishDate || new Date().toISOString().split('T')[0],
      author: {
        name: book.authorName,
        description: book.authorDescription || ''
      },
      license: 'All Rights Reserved',
      customLicense: '',
      contentFingerprints: [{ url: arweaveLink }],
      downloadableUrls: [{
        url: arweaveLink,
        type: fileType,
        fileName: ebookFile?.name || `${book.title}.${fileType}`
      }],
      language: 'zh',
      bookInfoUrl: '',
      tags: book.tags,
      coverUrl: `ar://${book.coverArweaveId}`,
      genre: ''
    })

    const { payload, computeISCNSalt } = useISCN({ iscnFormData })

    const contentMetadata = formatISCNTxPayload(payload.value)
    const metadata = {
      name: contentMetadata.name,
      description: contentMetadata.description,
      ...contentMetadata,
      symbol: 'BOOK',
      image: contentMetadata?.thumbnailUrl || '',
      external_link: contentMetadata?.url || '',
      nft_meta_collection_id: 'nft_book',
      nft_meta_collection_name: 'NFT Book',
      nft_meta_collection_description: 'NFT Book by Liker Land',
      recordTimestamp: new Date().toISOString()
    }

    const salt = computeISCNSalt(wallet.value!)

    const txParams = {
      address: LIKE_NFT_CONTRACT_ADDRESS as `0x${string}`,
      abi: LIKE_NFT_ABI,
      functionName: 'newBookNFT' as const,
      args: [
        salt,
        {
          creator: wallet.value!,
          updaters: [wallet.value!, LIKE_EVM_NFT_TARGET_ADDRESS],
          minters: [wallet.value!, LIKE_EVM_NFT_TARGET_ADDRESS],
          config: {
            name: metadata.name,
            symbol: 'BOOK',
            metadata: JSON.stringify(metadata),
            max_supply: DEFAULT_MAX_SUPPLY
          }
        },
        500
      ]
    }

    await assertSufficientBalanceForTransaction({
      wallet: wallet.value!,
      ...txParams
    })

    const txHash = await writeContractAsync(txParams)
    const receipt = await waitForTransactionReceipt({ hash: txHash })

    if (!receipt || receipt.status !== 'success') {
      throw new Error('NFT class creation failed')
    }

    if (!receipt.logs?.[0]?.address) {
      throw new Error('Invalid class ID in receipt')
    }

    const classId = receipt.logs[0].address
    book.classId = classId
    onProgress?.(book.id, { classId })
  }

  async function mintNFT (
    book: BulkUploadBook,
    callbacks: ProcessingCallbacks
  ): Promise<void> {
    const { onProgress } = callbacks
    currentStep.value = 'Minting NFT...'

    if (!book.classId) {
      throw new Error('Class ID not found')
    }

    // Get class metadata
    const classMetadata = await getClassMetadata(book.classId)
    if (!classMetadata) {
      throw new Error('Failed to get class metadata')
    }

    const mintCount = NFT_DEFAULT_MINT_AMOUNT

    // Grant minter role if needed
    await checkAndGrantMinter({
      classId: book.classId,
      wallet: wallet.value!
    })

    const fromTokenId = await getClassCurrentTokenId(book.classId)

    const nfts = [...Array(mintCount).keys()].map((i) => ({
      image: `ar://${book.coverArweaveId}`,
      external_url: `${BOOK3_URL}/store/${book.classId}/${Number(fromTokenId) + i}`,
      description: `Copy #${Number(fromTokenId) + i} of ${book.title}`,
      name: `${book.title} #${Number(fromTokenId) + i}`,
      attributes: [
        { trait_type: 'Author', value: book.authorName },
        { trait_type: 'Publisher', value: book.publisher }
      ]
    }))

    const txParams = {
      address: book.classId as `0x${string}`,
      abi: LIKE_NFT_CLASS_ABI,
      functionName: 'safeMintWithTokenId' as const,
      args: [
        fromTokenId,
        Array(mintCount).fill(wallet.value),
        Array(mintCount).fill(''),
        nfts.map(nft => JSON.stringify(nft))
      ]
    }

    await assertSufficientBalanceForTransaction({
      wallet: wallet.value!,
      ...txParams
    })

    const txHash = await writeContractAsync(txParams)
    const receipt = await waitForTransactionReceipt({ hash: txHash })

    if (!receipt || receipt.status !== 'success') {
      throw new Error('NFT minting failed')
    }

    book.mintTxHash = txHash
    onProgress?.(book.id, { mintTxHash: txHash })
  }

  async function createBookListing (
    book: BulkUploadBook,
    editionSettings: BulkUploadEditionSettings,
    callbacks: ProcessingCallbacks
  ): Promise<void> {
    currentStep.value = 'Creating book listing...'

    if (!book.classId) {
      throw new Error('Class ID not found')
    }

    const price = {
      name: {
        en: editionSettings.nameEn,
        zh: editionSettings.nameZh
      },
      description: {
        en: editionSettings.descriptionEn,
        zh: editionSettings.descriptionZh
      },
      priceInDecimal: Math.round(book.listPrice * 100),
      price: book.listPrice,
      stock: 0,
      isAutoDeliver: editionSettings.isAutoDeliver,
      isAllowCustomPrice: false,
      isUnlisted: false,
      autoMemo: ''
    }

    await newBookListing(book.classId, {
      defaultPaymentCurrency: 'USD',
      connectedWallets: null,
      moderatorWallets: [],
      prices: [price],
      mustClaimToView: true,
      enableCustomMessagePage: false,
      hideDownload: false
    })
  }

  async function processBooksSequentially (
    books: BulkUploadBook[],
    editionSettings: BulkUploadEditionSettings,
    callbacks: ProcessingCallbacks & {
      onBookComplete?: (book: BulkUploadBook, success: boolean) => void
      shouldContinue?: () => boolean
    }
  ): Promise<{ completed: number; failed: number }> {
    let completed = 0
    let failed = 0

    for (const book of books) {
      // Check if we should continue
      if (callbacks.shouldContinue && !callbacks.shouldContinue()) {
        break
      }

      // Skip already completed books
      if (book.status === BookUploadStatus.COMPLETED) {
        completed++
        continue
      }

      const success = await processBook(book, editionSettings, callbacks)

      if (success) {
        completed++
      } else {
        failed++
      }

      callbacks.onBookComplete?.(book, success)

      // Small delay between books to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 2000))
    }

    return { completed, failed }
  }

  return {
    isProcessing: readonly(isProcessing),
    currentBook: readonly(currentBook),
    currentStep: readonly(currentStep),
    processBook,
    processBooksSequentially
  }
}
