#!/usr/bin/env npx tsx

/**
 * Batch Publish Script for 3ook.com
 *
 * This script reads a CSV file with book metadata and publishes each book
 * through the complete pipeline: upload files → create NFT → mint → list
 *
 * Usage:
 *   npx tsx scripts/batch-publish.ts --csv <path-to-csv> --files <path-to-files-folder>
 *
 * Required environment variables:
 *   PRIVATE_KEY - Wallet private key for signing transactions
 *   LIKE_CO_API - API endpoint (default: https://api.like.co)
 *
 * CSV Format:
 *   book_title,book_description,author_name,author_description,publisher,language,
 *   isbn,publish_date,list_price,tags,cover_image_filename,pdf_filename,epub_filename
 */

import fs from 'fs'
import path from 'path'
import { parse as csvParse } from 'csv-parse/sync'
import { createHash } from 'crypto'
import { privateKeyToAccount } from 'viem/accounts'
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  encodeFunctionData,
  type Address,
  type Hex
} from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { importer } from 'ipfs-unixfs-importer'

// ============================================================================
// Configuration
// ============================================================================

const LIKE_CO_API = process.env.LIKE_CO_API || 'https://api.like.co'
const IS_TESTNET = process.env.IS_TESTNET === 'true'
const CHAIN = IS_TESTNET ? baseSepolia : base
const ARWEAVE_ENDPOINT = 'https://arweave.net'

// Contract addresses - these should match your deployment
const LIKE_NFT_CONTRACT_ADDRESS = process.env.LIKE_NFT_CONTRACT_ADDRESS as Address
const LIKE_EVM_NFT_TARGET_ADDRESS = process.env.LIKE_EVM_NFT_TARGET_ADDRESS as Address
const BOOK3_URL = process.env.BOOK3_URL || 'https://3ook.com'

const DEFAULT_MAX_SUPPLY = 18446744073709551615n
const DEFAULT_MINT_COUNT = 1

// ============================================================================
// ABIs (simplified versions)
// ============================================================================

const LIKE_NFT_ABI = [
  {
    name: 'newBookNFT',
    type: 'function',
    inputs: [
      { name: 'salt', type: 'bytes32' },
      {
        name: 'msgNewBookNFT',
        type: 'tuple',
        components: [
          { name: 'creator', type: 'address' },
          { name: 'updaters', type: 'address[]' },
          { name: 'minters', type: 'address[]' },
          {
            name: 'config',
            type: 'tuple',
            components: [
              { name: 'name', type: 'string' },
              { name: 'symbol', type: 'string' },
              { name: 'metadata', type: 'string' },
              { name: 'max_supply', type: 'uint64' }
            ]
          }
        ]
      },
      { name: 'royaltyFraction', type: 'uint96' }
    ],
    outputs: [{ name: '', type: 'address' }]
  }
] as const

const LIKE_NFT_CLASS_ABI = [
  {
    name: 'safeMintWithTokenId',
    type: 'function',
    inputs: [
      { name: 'fromTokenId', type: 'uint256' },
      { name: 'tos', type: 'address[]' },
      { name: 'memos', type: 'string[]' },
      { name: 'metadataList', type: 'string[]' }
    ],
    outputs: []
  },
  {
    name: 'currentTokenId',
    type: 'function',
    inputs: [],
    outputs: [{ name: '', type: 'uint256' }]
  },
  {
    name: 'grantRole',
    type: 'function',
    inputs: [
      { name: 'role', type: 'bytes32' },
      { name: 'account', type: 'address' }
    ],
    outputs: []
  },
  {
    name: 'hasRole',
    type: 'function',
    inputs: [
      { name: 'role', type: 'bytes32' },
      { name: 'account', type: 'address' }
    ],
    outputs: [{ name: '', type: 'bool' }]
  }
] as const

const MINTER_ROLE = '0x9f2df0fed2c77648de5860a4cc508cd0818c85b8b8a1ab4ceeef8d981c8956a6' as Hex

// ============================================================================
// Types
// ============================================================================

interface CSVRow {
  book_title: string
  book_description: string
  author_name: string
  author_description?: string
  publisher: string
  language?: string
  isbn?: string
  publish_date?: string
  list_price: string
  tags?: string
  cover_image_filename: string
  pdf_filename?: string
  epub_filename?: string
  status?: string
  remark?: string
}

interface BookRecord {
  rowIndex: number
  title: string
  description: string
  authorName: string
  authorDescription?: string
  publisher: string
  language: string
  isbn?: string
  publishDate?: string
  listPrice: number
  tags: string[]
  coverImageFilename: string
  pdfFilename?: string
  epubFilename?: string
  // Progress tracking
  status: 'pending' | 'uploading' | 'creating_nft' | 'minting' | 'listing' | 'completed' | 'failed'
  error?: string
  coverArweaveId?: string
  bookArweaveId?: string
  bookArweaveKey?: string
  classId?: string
  mintTxHash?: string
}

interface ProgressState {
  csvPath: string
  filesPath: string
  books: BookRecord[]
  currentIndex: number
  startedAt: string
  lastUpdatedAt: string
}

// ============================================================================
// Utility Functions
// ============================================================================

function log (message: string, ...args: any[]) {
  const timestamp = new Date().toISOString()
  console.log(`[${timestamp}] ${message}`, ...args)
}

function logError (message: string, ...args: any[]) {
  const timestamp = new Date().toISOString()
  console.error(`[${timestamp}] ERROR: ${message}`, ...args)
}

async function sleep (ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function calculateIPFSHash (buffer: Buffer): Promise<string> {
  const blockstore = {
    blocks: new Map<string, Uint8Array>(),
    async get (cid: any) {
      return this.blocks.get(cid.toString())
    },
    async put (cid: any, bytes: Uint8Array) {
      this.blocks.set(cid.toString(), bytes)
    },
    async * getAll () {
      for (const [key, value] of this.blocks) {
        yield { cid: key, block: value }
      }
    }
  }

  let lastCid: any
  for await (const result of importer([{ content: buffer }], blockstore as any, { cidVersion: 0 })) {
    lastCid = result.cid
  }
  return lastCid?.toString() || ''
}

function computeSalt (walletAddress: Address, arweaveUrl: string): Hex {
  const hash = createHash('sha256').update(arweaveUrl).digest()
  const data = hash.subarray(0, 10)
  const nonce = Buffer.from([0x00, 0x01]) // 1 for book press

  const salt = Buffer.alloc(32)
  Buffer.from(walletAddress.slice(2), 'hex').copy(salt, 0)
  nonce.copy(salt, 20)
  data.copy(salt, 22)

  return `0x${salt.toString('hex')}` as Hex
}

// ============================================================================
// API Functions
// ============================================================================

async function getArweavePublicKey (): Promise<string> {
  const response = await fetch(`${LIKE_CO_API}/arweave/v2/public_key`)
  const data = await response.json() as { publicKey: string }
  return data.publicKey
}

async function estimateArweaveFee (
  fileSize: number,
  ipfsHash?: string
): Promise<{ evmAddress: string; arweaveId?: string; ETH?: string }> {
  const response = await fetch(`${LIKE_CO_API}/arweave/v2/estimate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileSize, ipfsHash })
  })
  return response.json() as Promise<{ evmAddress: string; arweaveId?: string; ETH?: string }>
}

async function signArweavePayment (
  signatureData: string,
  fileSize: number,
  ipfsHash: string,
  txHash: string,
  token: string
): Promise<string> {
  const response = await fetch(`${LIKE_CO_API}/arweave/v2/sign_payment_data`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      signatureData,
      fileSize,
      ipfsHash,
      txToken: 'BASEETH',
      txHash
    })
  })
  const data = await response.json() as { signature: string }
  return data.signature
}

async function registerArweaveUpload (
  fileSize: number,
  ipfsHash: string,
  txHash: string,
  arweaveId: string,
  key: string | undefined,
  token: string
): Promise<{ link?: string }> {
  const response = await fetch(`${LIKE_CO_API}/arweave/v2/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ fileSize, ipfsHash, txHash, arweaveId, key })
  })
  return response.json() as Promise<{ link?: string }>
}

async function authenticateWallet (
  walletClient: ReturnType<typeof createWalletClient>,
  walletAddress: Address
): Promise<string> {
  const ts = Date.now()
  const payload = JSON.stringify({
    action: 'authorize',
    permissions: ['read', 'write', 'sign'],
    evmWallet: walletAddress,
    ts
  })

  const signature = await walletClient.signMessage({
    account: walletClient.account!,
    message: payload
  })

  const response = await fetch(`${LIKE_CO_API}/wallet/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signature,
      message: payload,
      wallet: walletAddress,
      signMethod: 'personal_sign',
      expiresIn: '30d'
    })
  })

  if (!response.ok) {
    throw new Error(`Authentication failed: ${response.statusText}`)
  }

  const data = await response.json() as { token: string }
  return data.token
}

async function createBookListing (
  classId: string,
  price: number,
  editionName: { en: string; zh: string },
  editionDescription: { en: string; zh: string },
  token: string
): Promise<void> {
  const priceData = {
    name: editionName,
    description: editionDescription,
    priceInDecimal: Math.round(price * 100),
    price,
    stock: 0,
    isAutoDeliver: true,
    isAllowCustomPrice: false,
    isUnlisted: false,
    autoMemo: ''
  }

  const response = await fetch(`${LIKE_CO_API}/likernft/book/store/${classId}/new`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      defaultPaymentCurrency: 'USD',
      connectedWallets: null,
      moderatorWallets: [],
      prices: [priceData],
      mustClaimToView: true,
      enableCustomMessagePage: false,
      hideDownload: false
    })
  })

  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`Failed to create book listing: ${errorText}`)
  }
}

// ============================================================================
// Upload Functions
// ============================================================================

class ArweaveProvider {
  pubKey: Buffer | null = null
  fileSize = 0
  ipfsHash = ''
  txHash = ''
  token = ''

  constructor (params: { publicKey: string; fileSize: number; ipfsHash: string; txHash: string; token: string }) {
    this.pubKey = Buffer.from(params.publicKey, 'base64')
    this.fileSize = params.fileSize
    this.ipfsHash = params.ipfsHash
    this.txHash = params.txHash
    this.token = params.token
  }

  getPublicKey () {
    return this.pubKey
  }

  getSigner = () => ({
    getAddress: () => this.pubKey?.toString(),
    _signTypedData: async (
      _domain: never,
      _types: never,
      message: { address: string; 'Transaction hash': Uint8Array }
    ) => {
      const convertedMsg = Buffer.from(message['Transaction hash']).toString('base64')
      const response = await fetch(`${LIKE_CO_API}/arweave/v2/sign_payment_data`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: this.token ? `Bearer ${this.token}` : ''
        },
        body: JSON.stringify({
          signatureData: convertedMsg,
          fileSize: this.fileSize,
          ipfsHash: this.ipfsHash,
          txToken: 'BASEETH',
          txHash: this.txHash
        })
      })
      const { signature } = await response.json() as { signature: string }
      const bSig = Buffer.from(signature, 'base64')
      const pad = Buffer.concat([Buffer.from([0]), bSig]).toString('hex')
      return pad
    }
  })

  _ready () {}
}

async function uploadToArweave (
  buffer: Buffer,
  fileType: string,
  ipfsHash: string,
  txHash: string,
  token: string,
  key?: string
): Promise<{ arweaveId: string; arweaveLink: string }> {
  const { WebIrys } = await import('@irys/sdk')

  const publicKey = await getArweavePublicKey()
  const provider = new ArweaveProvider({
    publicKey,
    fileSize: buffer.length,
    ipfsHash,
    txHash,
    token
  })

  const irys = new WebIrys({
    url: IS_TESTNET ? 'https://devnet.irys.xyz' : 'https://node1.irys.xyz',
    token: 'base-eth',
    wallet: { provider }
  })

  await irys.ready()

  const tags = [
    { name: 'App-Name', value: 'publish.3ook.com' },
    { name: 'App-Version', value: '2.0' },
    { name: 'User-Agent', value: 'publish.3ook.com' },
    { name: 'IPFS-CID', value: ipfsHash }
  ]
  if (fileType) {
    tags.push({ name: 'Content-Type', value: fileType })
  }
  if (key) {
    tags.push({ name: 'Content-Encoding', value: 'aes256gcm' })
  }

  const response = await irys.upload(buffer, { tags })
  const arweaveId = response.id

  // Register with backend
  let arweaveLink = `${ARWEAVE_ENDPOINT}/${arweaveId}`
  if (arweaveId) {
    const regResult = await registerArweaveUpload(buffer.length, ipfsHash, txHash, arweaveId, key, token)
    if (regResult?.link) {
      arweaveLink = regResult.link
    }
  }

  return { arweaveId, arweaveLink }
}

// ============================================================================
// Main Processing Functions
// ============================================================================

async function processBook (
  book: BookRecord,
  filesPath: string,
  walletClient: ReturnType<typeof createWalletClient>,
  publicClient: ReturnType<typeof createPublicClient>,
  token: string,
  editionSettings: { nameEn: string; nameZh: string; descEn: string; descZh: string }
): Promise<void> {
  const walletAddress = walletClient.account!.address

  // Step 1: Upload cover image
  if (!book.coverArweaveId) {
    log(`[${book.rowIndex}] Uploading cover image: ${book.coverImageFilename}`)
    book.status = 'uploading'

    const coverPath = path.join(filesPath, book.coverImageFilename)
    if (!fs.existsSync(coverPath)) {
      throw new Error(`Cover image not found: ${coverPath}`)
    }

    const coverBuffer = fs.readFileSync(coverPath)
    const coverIpfsHash = await calculateIPFSHash(coverBuffer)

    // Estimate fee
    const estimate = await estimateArweaveFee(coverBuffer.length, coverIpfsHash)

    if (estimate.arweaveId) {
      // File already exists
      book.coverArweaveId = estimate.arweaveId
      log(`[${book.rowIndex}] Cover already on Arweave: ${estimate.arweaveId}`)
    } else if (estimate.ETH && estimate.evmAddress) {
      // Need to pay and upload
      const memo = JSON.stringify({ ipfs: coverIpfsHash, fileSize: coverBuffer.length })

      log(`[${book.rowIndex}] Sending Arweave fee transaction...`)
      const txHash = await walletClient.sendTransaction({
        account: walletClient.account!,
        to: estimate.evmAddress as Address,
        value: parseEther(estimate.ETH),
        data: `0x${Buffer.from(memo).toString('hex')}` as Hex,
        chain: CHAIN
      })

      log(`[${book.rowIndex}] Waiting for transaction confirmation...`)
      await publicClient.waitForTransactionReceipt({ hash: txHash })

      // Get file MIME type
      const ext = path.extname(book.coverImageFilename).toLowerCase()
      const mimeType = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/jpeg'

      log(`[${book.rowIndex}] Uploading to Arweave...`)
      const { arweaveId } = await uploadToArweave(coverBuffer, mimeType, coverIpfsHash, txHash, token)
      book.coverArweaveId = arweaveId
      log(`[${book.rowIndex}] Cover uploaded: ${arweaveId}`)
    }
  }

  // Step 2: Upload ebook file
  if (!book.bookArweaveId) {
    const ebookFilename = book.epubFilename || book.pdfFilename
    if (!ebookFilename) {
      throw new Error('No ebook file specified')
    }

    log(`[${book.rowIndex}] Uploading ebook: ${ebookFilename}`)

    const ebookPath = path.join(filesPath, ebookFilename)
    if (!fs.existsSync(ebookPath)) {
      throw new Error(`Ebook file not found: ${ebookPath}`)
    }

    const ebookBuffer = fs.readFileSync(ebookPath)
    const ebookIpfsHash = await calculateIPFSHash(ebookBuffer)

    const estimate = await estimateArweaveFee(ebookBuffer.length, ebookIpfsHash)

    if (estimate.arweaveId) {
      book.bookArweaveId = estimate.arweaveId
      log(`[${book.rowIndex}] Ebook already on Arweave: ${estimate.arweaveId}`)
    } else if (estimate.ETH && estimate.evmAddress) {
      const memo = JSON.stringify({ ipfs: ebookIpfsHash, fileSize: ebookBuffer.length })

      log(`[${book.rowIndex}] Sending Arweave fee transaction...`)
      const txHash = await walletClient.sendTransaction({
        account: walletClient.account!,
        to: estimate.evmAddress as Address,
        value: parseEther(estimate.ETH),
        data: `0x${Buffer.from(memo).toString('hex')}` as Hex,
        chain: CHAIN
      })

      log(`[${book.rowIndex}] Waiting for transaction confirmation...`)
      await publicClient.waitForTransactionReceipt({ hash: txHash })

      const mimeType = book.epubFilename ? 'application/epub+zip' : 'application/pdf'

      log(`[${book.rowIndex}] Uploading to Arweave...`)
      const { arweaveId } = await uploadToArweave(ebookBuffer, mimeType, ebookIpfsHash, txHash, token)
      book.bookArweaveId = arweaveId
      log(`[${book.rowIndex}] Ebook uploaded: ${arweaveId}`)
    }
  }

  // Step 3: Create NFT class
  if (!book.classId) {
    log(`[${book.rowIndex}] Creating NFT class...`)
    book.status = 'creating_nft'

    const arweaveUrl = book.bookArweaveKey
      ? `${LIKE_CO_API}/arweave/v2/link/${book.bookArweaveId}?key=${book.bookArweaveKey}`
      : `ar://${book.bookArweaveId}`

    const fileType = book.epubFilename ? 'epub' : 'pdf'
    const fileName = book.epubFilename || book.pdfFilename || `${book.title}.${fileType}`

    const contentMetadata = {
      '@type': 'Book',
      name: book.title,
      description: book.description,
      author: book.authorName,
      authorDescription: book.authorDescription,
      publisher: book.publisher,
      isbn: book.isbn,
      datePublished: book.publishDate,
      inLanguage: book.language,
      keywords: book.tags,
      thumbnailUrl: `ar://${book.coverArweaveId}`,
      usageInfo: 'All Rights Reserved',
      contentFingerprints: [arweaveUrl],
      potentialAction: {
        '@type': 'ReadAction',
        target: [{
          '@type': 'EntryPoint',
          contentType: fileType === 'epub' ? 'application/epub+zip' : 'application/pdf',
          url: arweaveUrl,
          name: fileName,
          encodingType: book.bookArweaveKey ? 'aes256gcm' : undefined
        }]
      }
    }

    const metadata = {
      ...contentMetadata,
      symbol: 'BOOK',
      image: `ar://${book.coverArweaveId}`,
      external_link: '',
      nft_meta_collection_id: 'nft_book',
      nft_meta_collection_name: 'NFT Book',
      nft_meta_collection_description: 'NFT Book by Liker Land',
      recordTimestamp: new Date().toISOString()
    }

    const salt = computeSalt(walletAddress, arweaveUrl)

    const txHash = await walletClient.writeContract({
      address: LIKE_NFT_CONTRACT_ADDRESS,
      abi: LIKE_NFT_ABI,
      functionName: 'newBookNFT',
      args: [
        salt,
        {
          creator: walletAddress,
          updaters: [walletAddress, LIKE_EVM_NFT_TARGET_ADDRESS],
          minters: [walletAddress, LIKE_EVM_NFT_TARGET_ADDRESS],
          config: {
            name: metadata.name,
            symbol: 'BOOK',
            metadata: JSON.stringify(metadata),
            max_supply: DEFAULT_MAX_SUPPLY
          }
        },
        500n // 5% royalty
      ],
      chain: CHAIN,
      account: walletClient.account!
    })

    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash })

    if (receipt.status !== 'success') {
      throw new Error('NFT class creation failed')
    }

    // Get classId from logs
    const classId = receipt.logs[0]?.address
    if (!classId) {
      throw new Error('Failed to get class ID from transaction receipt')
    }

    book.classId = classId
    log(`[${book.rowIndex}] NFT class created: ${classId}`)
  }

  // Step 4: Mint NFT
  log(`[${book.rowIndex}] Minting NFT...`)
  book.status = 'minting'

  // Check and grant minter role if needed
  const hasMinterRole = await publicClient.readContract({
    address: book.classId as Address,
    abi: LIKE_NFT_CLASS_ABI,
    functionName: 'hasRole',
    args: [MINTER_ROLE, walletAddress]
  })

  if (!hasMinterRole) {
    const grantTx = await walletClient.writeContract({
      address: book.classId as Address,
      abi: LIKE_NFT_CLASS_ABI,
      functionName: 'grantRole',
      args: [MINTER_ROLE, walletAddress],
      chain: CHAIN,
      account: walletClient.account!
    })
    await publicClient.waitForTransactionReceipt({ hash: grantTx })
  }

  // Get current token ID
  const fromTokenId = await publicClient.readContract({
    address: book.classId as Address,
    abi: LIKE_NFT_CLASS_ABI,
    functionName: 'currentTokenId'
  })

  // Prepare NFT metadata
  const nftMetadata = {
    image: `ar://${book.coverArweaveId}`,
    external_url: `${BOOK3_URL}/store/${book.classId}/${fromTokenId}`,
    description: `Copy #${fromTokenId} of ${book.title}`,
    name: `${book.title} #${fromTokenId}`,
    attributes: [
      { trait_type: 'Author', value: book.authorName },
      { trait_type: 'Publisher', value: book.publisher }
    ]
  }

  const mintTx = await walletClient.writeContract({
    address: book.classId as Address,
    abi: LIKE_NFT_CLASS_ABI,
    functionName: 'safeMintWithTokenId',
    args: [
      fromTokenId,
      [walletAddress],
      [''],
      [JSON.stringify(nftMetadata)]
    ],
    chain: CHAIN,
    account: walletClient.account!
  })

  const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintTx })
  if (mintReceipt.status !== 'success') {
    throw new Error('NFT minting failed')
  }

  book.mintTxHash = mintTx
  log(`[${book.rowIndex}] NFT minted: ${mintTx}`)

  // Step 5: Create book listing
  log(`[${book.rowIndex}] Creating book listing...`)
  book.status = 'listing'

  await createBookListing(
    book.classId,
    book.listPrice,
    { en: editionSettings.nameEn, zh: editionSettings.nameZh },
    { en: editionSettings.descEn, zh: editionSettings.descZh },
    token
  )

  book.status = 'completed'
  log(`[${book.rowIndex}] Book published successfully: ${book.title}`)
}

// ============================================================================
// Progress Management
// ============================================================================

function loadProgress (progressPath: string): ProgressState | null {
  if (fs.existsSync(progressPath)) {
    const data = fs.readFileSync(progressPath, 'utf-8')
    return JSON.parse(data)
  }
  return null
}

function saveProgress (progressPath: string, state: ProgressState): void {
  state.lastUpdatedAt = new Date().toISOString()
  fs.writeFileSync(progressPath, JSON.stringify(state, null, 2))
}

// ============================================================================
// Main Entry Point
// ============================================================================

async function main () {
  const args = process.argv.slice(2)

  // Parse arguments
  let csvPath = ''
  let filesPath = ''
  let resume = false

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--csv' && args[i + 1]) {
      csvPath = args[++i]
    } else if (args[i] === '--files' && args[i + 1]) {
      filesPath = args[++i]
    } else if (args[i] === '--resume') {
      resume = true
    }
  }

  if (!csvPath || !filesPath) {
    console.log(`
Usage: npx tsx scripts/batch-publish.ts --csv <path> --files <path> [--resume]

Options:
  --csv <path>     Path to the CSV file with book metadata
  --files <path>   Path to the folder containing cover images and ebook files
  --resume         Resume from previous progress

Required Environment Variables:
  PRIVATE_KEY                   Wallet private key
  LIKE_NFT_CONTRACT_ADDRESS     NFT factory contract address
  LIKE_EVM_NFT_TARGET_ADDRESS   NFT target address for minters/updaters

Optional Environment Variables:
  LIKE_CO_API                   API endpoint (default: https://api.like.co)
  IS_TESTNET                    Use testnet (default: false)
  BOOK3_URL                     Book3 URL (default: https://3ook.com)
`)
    process.exit(1)
  }

  // Validate environment
  const privateKey = process.env.PRIVATE_KEY as Hex
  if (!privateKey) {
    logError('PRIVATE_KEY environment variable is required')
    process.exit(1)
  }

  if (!LIKE_NFT_CONTRACT_ADDRESS) {
    logError('LIKE_NFT_CONTRACT_ADDRESS environment variable is required')
    process.exit(1)
  }

  if (!LIKE_EVM_NFT_TARGET_ADDRESS) {
    logError('LIKE_EVM_NFT_TARGET_ADDRESS environment variable is required')
    process.exit(1)
  }

  // Initialize wallet
  const account = privateKeyToAccount(privateKey)
  const walletClient = createWalletClient({
    account,
    chain: CHAIN,
    transport: http()
  })
  const publicClient = createPublicClient({
    chain: CHAIN,
    transport: http()
  })

  log(`Wallet address: ${account.address}`)
  log(`Chain: ${CHAIN.name}`)

  // Authenticate with API
  log('Authenticating with API...')
  const token = await authenticateWallet(walletClient, account.address)
  log('Authentication successful')

  // Load or create progress state
  const progressPath = path.join(path.dirname(csvPath), 'batch-publish-progress.json')
  let state: ProgressState

  if (resume && fs.existsSync(progressPath)) {
    log('Resuming from previous progress...')
    state = loadProgress(progressPath)!
  } else {
    // Parse CSV
    log(`Parsing CSV: ${csvPath}`)
    const csvContent = fs.readFileSync(csvPath, 'utf-8')
    const rows = csvParse(csvContent, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true
    }) as CSVRow[]

    const books: BookRecord[] = rows.map((row, index) => ({
      rowIndex: index + 1,
      title: row.book_title,
      description: row.book_description,
      authorName: row.author_name,
      authorDescription: row.author_description,
      publisher: row.publisher,
      language: row.language || 'zh',
      isbn: row.isbn,
      publishDate: row.publish_date,
      listPrice: parseFloat(row.list_price) || 0,
      tags: row.tags ? row.tags.split(',').map(t => t.trim()) : [],
      coverImageFilename: row.cover_image_filename,
      pdfFilename: row.pdf_filename || undefined,
      epubFilename: row.epub_filename || undefined,
      status: 'pending' as const
    }))

    state = {
      csvPath,
      filesPath,
      books,
      currentIndex: 0,
      startedAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString()
    }

    log(`Found ${books.length} books to process`)
  }

  // Edition settings
  const editionSettings = {
    nameEn: 'Standard Edition',
    nameZh: '標準版',
    descEn: 'Standard digital edition',
    descZh: '標準數位版'
  }

  // Process books
  for (let i = state.currentIndex; i < state.books.length; i++) {
    const book = state.books[i]
    state.currentIndex = i

    if (book.status === 'completed') {
      log(`[${book.rowIndex}] Skipping completed: ${book.title}`)
      continue
    }

    log(`\n[${book.rowIndex}/${state.books.length}] Processing: ${book.title}`)

    try {
      await processBook(
        book,
        state.filesPath,
        walletClient,
        publicClient,
        token,
        editionSettings
      )
    } catch (error: any) {
      book.status = 'failed'
      book.error = error.message
      logError(`[${book.rowIndex}] Failed: ${error.message}`)
    }

    saveProgress(progressPath, state)

    // Delay between books
    if (i < state.books.length - 1) {
      await sleep(2000)
    }
  }

  // Summary
  const completed = state.books.filter(b => b.status === 'completed').length
  const failed = state.books.filter(b => b.status === 'failed').length

  log('\n========================================')
  log('Batch publish completed!')
  log(`  Total: ${state.books.length}`)
  log(`  Completed: ${completed}`)
  log(`  Failed: ${failed}`)
  log('========================================')

  if (failed > 0) {
    log('\nFailed books:')
    state.books
      .filter(b => b.status === 'failed')
      .forEach(b => log(`  - [${b.rowIndex}] ${b.title}: ${b.error}`))
  }
}

main().catch((error) => {
  logError('Fatal error:', error)
  process.exit(1)
})
