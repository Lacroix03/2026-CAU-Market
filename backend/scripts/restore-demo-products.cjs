// Local demo data only. The executable entry point always targets Firebase emulators.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');

async function restore({ db, bucket, uid, nickname, fixtureDir }) {
  const { products } = JSON.parse(await fs.readFile(path.join(fixtureDir, 'products.json'), 'utf8'));
  if (!Array.isArray(products) || products.length !== 3) throw new Error('Invalid fixture file.');
  let created = 0, skipped = 0;
  for (const item of products) {
    const prior = await db.collection('products').where('sellerId', '==', uid).get();
    if (prior.docs.some(doc => doc.data().title === item.title)) { skipped++; continue; }
    if (!Array.isArray(item.images) || item.images.length < 1 || item.images.length > 15) throw new Error('Invalid fixture images.');
    const ref = db.collection('products').doc();
    const imageUrls = [], uploaded = [];
    try {
      for (let i = 0; i < item.images.length; i++) {
        if (!/^images\/[a-z]+-[1-9][0-9]*\.jpg$/.test(item.images[i])) throw new Error('Invalid image path.');
        const bytes = await fs.readFile(path.join(fixtureDir, item.images[i]));
        const objectPath = `products/${ref.id}/${i}.jpg`;
        const token = crypto.randomUUID();
        await bucket.file(objectPath).save(bytes, { resumable: false, preconditionOpts:{ifGenerationMatch:0}, metadata: {
          contentType:'image/jpeg', metadata: { firebaseStorageDownloadTokens: token, contentHash: crypto.createHash('sha256').update(bytes).digest('hex') }
        }});
        uploaded.push(objectPath);
        imageUrls.push(`http://127.0.0.1:9199/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`);
      }
      const batch = db.batch();
      batch.create(ref, { productId:ref.id, sellerId:uid, sellerNickname:nickname,
        title:item.title, description:item.description, price:item.price, category:item.category, condition:item.condition,
        imageUrls, place:item.place, placeDetail:item.placeDetail, disposeBy:null, status:item.status,
        createdAt:FieldValue.serverTimestamp(), updatedAt:FieldValue.serverTimestamp() });
      batch.create(db.collection('productAssets').doc(ref.id), {sellerId:uid, nextImageIndex:item.images.length});
      await batch.commit();
      created++;
    } catch (err) {
      // If commit outcome is uncertain, retain objects rather than delete a committed product's photos.
      let snapshot;
      try { snapshot = await ref.get(); } catch { throw new Error('Restore failed; the commit outcome is unknown. Inspect the emulator before retrying.'); }
      if (!snapshot.exists) for (const objectPath of uploaded) await bucket.file(objectPath).delete({ignoreNotFound:true});
      throw err;
    }
  }
  return {created, skipped};
}

async function main() {
  const email = process.argv[2];
  if (!email || process.argv.length !== 3) throw new Error('Usage: node backend/scripts/restore-demo-products.cjs SELLER_EMAIL');
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
  const app = initializeApp({projectId:'demo-cau-market', storageBucket:'demo-cau-market.appspot.com'});
  const user = await getAuth(app).getUserByEmail(email);
  const db = getFirestore(app);
  const profile = await db.collection('users').doc(user.uid).get();
  if (!profile.exists || typeof profile.data().nickname !== 'string') throw new Error('Register this seller in the local app first.');
  const result = await restore({db, bucket:getStorage(app).bucket(), uid:user.uid,
    nickname:profile.data().nickname, fixtureDir:path.resolve(__dirname, '../../demo-data')});
  console.log(`Restored ${result.created} products; skipped ${result.skipped} existing titles for this seller.`);
}
if (require.main === module) main().catch(() => { console.error('Restore failed. Check that the local emulators are running and the seller account has registered.'); process.exitCode = 1; });
module.exports = {restore};
