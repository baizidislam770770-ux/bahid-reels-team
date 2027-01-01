const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// uploads ফোল্ডার ও videos.json ফাইলের সঠিক পাথ
const uploadsDir = path.join(__dirname, 'uploads');
const dataFile = path.join(__dirname, 'videos.json');

// uploads ফোল্ডার না থাকলে তৈরি করবে
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// videos.json ফাইল না থাকলে খালি তালিকা তৈরি করবে
if (!fs.existsSync(dataFile)) {
  fs.writeFileSync(dataFile, JSON.stringify([]), 'utf8');
}

// JSON ডাটা পড়া ও লেখার ফাংশন
function readVideos() {
  try {
    return JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  } catch (err) {
    return [];
  }
}

function saveVideos(videos) {
  fs.writeFileSync(dataFile, JSON.stringify(videos, null, 2), 'utf8');
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => cb(null, Date.now() + path.extname(file.originalname))
});

const upload = multer({ storage });
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});
app.use(express.json());
app.use(express.static(__dirname));
app.use('/uploads', express.static(uploadsDir));

// সব ভিডিওর তালিকা পাওয়ার API
app.get('/videos', (req, res) => {
  const videos = readVideos();
  res.json(videos);
});

// ভিডিও আপলোড করার API
app.post('/upload', upload.single('video'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ status: 'error', message: 'ভিডিও ফাইল পাওয়া যায়নি' });
  }

  const newVideo = {
    id: Date.now().toString(),
    caption: req.body.caption || '',
    videoUrl: '/uploads/' + req.file.filename,
    likes: 0,
    comments: []
  };

  const videos = readVideos();
  videos.unshift(newVideo);
  saveVideos(videos);

  res.json({ status: 'ok', video: newVideo });
});

app.listen(PORT, () => console.log(`সার্ভার চলছে: http://localhost:${PORT}`));
