# Batch Publish Script

A command-line tool for bulk publishing books to 3ook.com.

## Prerequisites

1. Node.js 20+
2. A wallet with Base ETH for gas and Arweave storage fees
3. The wallet must be registered on 3ook.com

## Setup

1. Create a `.env.batch` file (or set environment variables):

```bash
# Required
PRIVATE_KEY=0x...                           # Your wallet private key
LIKE_NFT_CONTRACT_ADDRESS=0x...             # NFT factory contract
LIKE_EVM_NFT_TARGET_ADDRESS=0x...           # Target address for minters

# Optional
LIKE_CO_API=https://api.like.co             # API endpoint
IS_TESTNET=false                            # Use testnet
BOOK3_URL=https://3ook.com                  # Book3 URL
```

## CSV Format

Create a CSV file with the following columns:

| Column | Required | Description |
|--------|----------|-------------|
| `book_title` | Yes | Book title |
| `book_description` | Yes | Book description |
| `author_name` | Yes | Author name(s), comma-separated for multiple |
| `author_description` | No | Author bio |
| `publisher` | Yes | Publisher name |
| `language` | No | Language code (default: zh) |
| `isbn` | No | ISBN-10 or ISBN-13 |
| `publish_date` | No | Publication date (YYYY-MM-DD) |
| `list_price` | Yes | Price in USD |
| `tags` | No | Tags, comma-separated |
| `cover_image_filename` | Yes | Cover image filename |
| `pdf_filename` | Conditional | PDF filename (at least one of PDF/EPUB required) |
| `epub_filename` | Conditional | EPUB filename (at least one of PDF/EPUB required) |

### Example CSV

```csv
book_title,book_description,author_name,author_description,publisher,language,isbn,publish_date,list_price,tags,cover_image_filename,pdf_filename,epub_filename
Sample Book One,This is a sample description.,Author A,Author A bio,Sample Publisher,en,9781234567890,2024-01-01,9.99,"sample,fiction",cover1.jpg,book1.pdf,
示例書籍二,這是一本中文示例書籍。,"作者甲, 作者乙",,示例出版社,zh,,2023-06-15,0.99,"示例,非小說",cover2.png,,book2.epub
```

## Usage

```bash
# Basic usage
npm run batch-publish -- --csv /path/to/books.csv --files /path/to/files

# With environment file
env $(cat .env.batch | xargs) npm run batch-publish -- --csv /path/to/books.csv --files /path/to/files

# Resume from previous progress
npm run batch-publish -- --csv /path/to/books.csv --files /path/to/files --resume
```

## File Organization

Place your files in a folder structure like:

```
/path/to/files/
├── cover1.jpg
├── cover2.png
├── book1.pdf
└── book2.epub
```

The script matches files by filename (case-insensitive).

## Progress & Resume

The script saves progress to `batch-publish-progress.json` in the same directory as the CSV file. If the script is interrupted, use the `--resume` flag to continue from where it left off.

## Output

The script will:
1. Upload cover images to Arweave
2. Upload ebook files to Arweave
3. Create NFT class (ISCN registration)
4. Mint initial NFT
5. Create book listing on 3ook.com

Each book's `classId` will be saved in the progress file.

## Troubleshooting

### "Insufficient balance"
Ensure your wallet has enough Base ETH for:
- Gas fees for NFT creation and minting
- Arweave storage fees (varies by file size)

### "Cover image not found"
Check that the filename in the CSV matches the actual file (case-insensitive).

### "Authentication failed"
Ensure your wallet is registered on 3ook.com and has signed the authorization message.

## Costs

Approximate costs per book:
- Arweave storage: ~$0.01-0.10 depending on file size
- NFT creation gas: ~$0.05-0.10
- NFT minting gas: ~$0.02-0.05
- Book listing API: Free

Total: ~$0.10-0.30 per book on Base mainnet
