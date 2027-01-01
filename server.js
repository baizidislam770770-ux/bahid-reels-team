const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

const uploadsDir = path.join(__dirname, 'uploads');
const dataFile = path.join(__dirname, 'videos.json');

if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

if (!fs.existsSync(dataFile)) {
  fs.writeFileSync(dataFile, JSON.stringify([]), 'utf8');
}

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

app.use(express.json());
app.use('/uploads', express.static(uploadsDir));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/videos', (req, res) => {
  const videos = readVideos();
  res.json(videos);
});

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

// লাইক বাড়ানো বা কমানোর (toggle) API
app.post('/videos/:id/like', (req, res) => {
  const videos = readVideos();
  const video = videos.find(v => String(v.id) === String(req.params.id));
  if (!video) {
    return res.status(404).json({ status: 'error', message: 'ভিডিও পাওয়া যায়নি' });
  }

  const action = req.body && req.body.action === 'unlike' ? 'unlike' : 'like';
  const currentLikes = Number(video.likes) || 0;

  if (action === 'unlike') {
    video.likes = Math.max(0, currentLikes - 1);
  } else {
    video.likes = currentLikes + 1;
  }

  saveVideos(videos);
  res.json({ status: 'ok', likes: video.likes });
});

app.post('/videos/:id/comment', (req, res) => {
  const text = (req.body.text || '').trim();
  if (!text) {
    return res.status(400).json({ status: 'error', message: 'কমেন্ট খালি রাখা যাবে না' });
  }

  const videos = readVideos();
  const video = videos.find(v => String(v.id) === String(req.params.id));
  if (!video) {
    return res.status(404).json({ status: 'error', message: 'ভিডিও পাওয়া যায়নি' });
  }

  video.comments = video.comments || [];
  video.comments.push(text);
  saveVideos(videos);
  res.json({ status: 'ok', comments: video.comments });
});

app.delete('/videos/:id', (req, res) => {
  const videos = readVideos();
  const index = videos.findIndex(v => String(v.id) === String(req.params.id));
  if (index === -1) {
    return res.status(404).json({ status: 'error', message: 'ভিডিও পাওয়া যায়নি' });
  }

  const [removed] = videos.splice(index, 1);
  saveVideos(videos);

  if (removed && removed.videoUrl) {
    try {
      const safeName = path.basename(removed.videoUrl);
      const filePath = path.join(uploadsDir, safeName);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (err) {
      console.error('ফাইল ডিলিট করতে সমস্যা:', err);
    }
  }

  res.json({ status: 'ok' });
});

app.listen(PORT, () => console.log(`সার্ভার চলছে: http://localhost:${PORT}`));
