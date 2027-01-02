const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'change_this_secret_key';

app.use(express.json({ limit: '5mb' }));
app.use(express.static('public'));

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

let dbReady = false;
let dbErrorMessage = 'MONGODB_URI সেট করা হয়নি।';

async function connectDatabase() {
  if (!process.env.MONGODB_URI) {
    dbReady = false;
    dbErrorMessage = 'MONGODB_URI পরিবেশ ভেরিয়েবলে পাওয়া যায়নি।';
    console.error(dbErrorMessage);
    return;
  }

  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 8000
    });
    dbReady = true;
    dbErrorMessage = '';
    console.log('MongoDB connected');
  } catch (err) {
    dbReady = false;
    dbErrorMessage = err && err.message ? err.message : 'MongoDB সংযোগ ব্যর্থ হয়েছে।';
    console.error('MongoDB connection error:', dbErrorMessage);
  }
}

connectDatabase();

mongoose.connection.on('connected', () => {
  dbReady = true;
  dbErrorMessage = '';
});

mongoose.connection.on('disconnected', () => {
  dbReady = false;
});

function ensureDb(req, res, next) {
  if (dbReady && mongoose.connection.readyState === 1) {
    return next();
  }
  return res.status(503).json({
    message: 'স্থায়ী ডাটাবেস (MongoDB) এই মুহূর্তে সংযুক্ত নেই। MONGODB_URI ও Network Access যাচাই করুন।'
  });
}

function buildHandle(email, phone) {
  const source = email
    ? email.split('@')[0]
    : phone
      ? `user_${phone.replace(/\D/g, '').slice(-6)}`
      : 'user';
  const clean = source.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() || 'user';
  const pin = Math.floor(1000 + Math.random() * 9000);
  return `${clean.slice(0, 14)}_${pin}`;
}

const BLOCKED_KEYWORDS = [
  'spam',
  'scam',
  'fake giveaway',
  'স্প্যাম',
  'স্ক্যাম'
];

function checkCommunityGuidelines(captionText = '') {
  const normalized = String(captionText || '').toLowerCase();
  const matched = BLOCKED_KEYWORDS.filter((word) => normalized.includes(word.toLowerCase()));

  if (matched.length > 0) {
    return {
      violated: true,
      monetizationEligible: false,
      reason: 'কমিউনিটি গাইডলাইন ভঙ্গ করা হয়েছে। এই ভিডিওর জন্য কোনো মনিটাইজেশন দেওয়া হবে না।',
      matchedKeywords: matched
    };
  }

  return {
    violated: false,
    monetizationEligible: true,
    reason: 'কমিউনিটি গাইডলাইন অনুযায়ী সঠিক রয়েছে; ভিডিওটি মনিটাইজেশনের জন্য যোগ্য।',
    matchedKeywords: []
  };
}

const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, trim: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    phone: { type: String, default: '', trim: true },
    password: { type: String, required: true },
    avatarUrl: { type: String, default: '' },
    following: { type: [String], default: [] }
  },
  { timestamps: true }
);

const videoSchema = new mongoose.Schema(
  {
    userId: { type: String, default: '' },
    author: { type: String, required: true },
    username: { type: String, required: true },
    caption: { type: String, default: '' },
    videoUrl: { type: String, required: true },
    publicId: { type: String, default: '' },
    duration: { type: Number, default: 0 },
    likes: { type: Number, default: 0 },
    likedBy: { type: [String], default: [] },
    comments: { type: [String], default: [] },
    guidelineViolation: { type: Boolean, default: false },
    monetizationEligible: { type: Boolean, default: true },
    guidelineNotice: {
      type: String,
      default: 'কমিউনিটি গাইডলাইন অনুযায়ী সঠিক রয়েছে; ভিডিওটি মনিটাইজেশনের জন্য যোগ্য।'
    }
  },
  { timestamps: true }
);

const messageSchema = new mongoose.Schema(
  {
    senderId: { type: String, required: true },
    receiverId: { type: String, required: true },
    text: { type: String, required: true }
  },
  { timestamps: true }
);

const User = mongoose.models.User || mongoose.model('User', userSchema);
const Video = mongoose.models.Video || mongoose.model('Video', videoSchema);
const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 * 1024 }
});

function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) {
    return res.status(401).json({ message: 'লগইন টোকেন পাওয়া যায়নি।' });
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ message: 'টোকেন সঠিক নয় বা মেয়াদ শেষ হয়েছে।' });
  }
}

app.get('/health/db', (req, res) => {
  res.json({
    connected: dbReady && mongoose.connection.readyState === 1,
    error: dbErrorMessage
  });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.post('/api/auth/signup', ensureDb, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');

    if (!email && !phone) {
      return res.status(400).json({ message: 'জিমেইল বা ফোন নাম্বার দিন।' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'পাসওয়ার্ড অন্তত ৬ অক্ষরের হতে হবে।' });
    }

    const orList = [];
    if (email) orList.push({ email });
    if (phone) orList.push({ phone });

    const exists = await User.findOne({ $or: orList });
    if (exists) {
      const token = jwt.sign(
        { id: String(exists._id), username: exists.username },
        JWT_SECRET,
        { expiresIn: '365d' }
      );
      return res.status(200).json({
        status: 'ok',
        message: 'আগে থেকে থাকা ডাটাবেস অ্যাকাউন্টে যুক্ত হয়েছে!',
        token,
        user: {
          id: String(exists._id),
          username: exists.username,
          email: exists.email,
          phone: exists.phone,
          avatarUrl: exists.avatarUrl,
          following: Array.isArray(exists.following) ? exists.following : []
        }
      });
    }

    let username = buildHandle(email, phone);
    if (await User.findOne({ username })) {
      username = buildHandle(email, phone);
    }

    const created = await User.create({ username, email, phone, password });
    const token = jwt.sign(
      { id: String(created._id), username: created.username },
      JWT_SECRET,
      { expiresIn: '365d' }
    );

    return res.status(201).json({
      status: 'ok',
      message: 'অ্যাকাউন্ট স্থায়ী ডাটাবেসে তৈরি হয়েছে!',
      token,
      user: {
        id: String(created._id),
        username: created.username,
        email: created.email,
        phone: created.phone,
        avatarUrl: created.avatarUrl,
        following: Array.isArray(created.following) ? created.following : []
      }
    });
  } catch (err) {
    console.error('Signup error:', err);
    return res.status(500).json({ message: 'সাইন আপ করতে সমস্যা হয়েছে।' });
  }
});

app.post('/api/auth/login', ensureDb, async (req, res) => {
  try {
    const identifier = String(req.body.emailOrUsername || '').trim();
    const password = String(req.body.password || '');

    const user = await User.findOne({
      $or: [
        { username: identifier },
        { email: identifier.toLowerCase() },
        { phone: identifier }
      ]
    });

    if (!user || user.password !== password) {
      return res.status(401).json({ message: 'তথ্য বা পাসওয়ার্ড সঠিক নয়।' });
    }

    const token = jwt.sign(
      { id: String(user._id), username: user.username },
      JWT_SECRET,
      { expiresIn: '365d' }
    );

    return res.json({
      status: 'ok',
      message: 'লগইন সফল হয়েছে!',
      token,
      user: {
        id: String(user._id),
        username: user.username,
        email: user.email,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        following: Array.isArray(user.following) ? user.following : []
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ message: 'লগইন করতে সমস্যা হয়েছে।' });
  }
});

app.get('/api/auth/me', ensureDb, verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) {
      return res.status(404).json({ message: 'ইউজার ডাটাবেসে পাওয়া যায়নি।' });
    }
    return res.json({ user });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'তথ্য আনতে সমস্যা হয়েছে।' });
  }
});

app.post('/api/auth/avatar', ensureDb, verifyToken, async (req, res) => {
  try {
    const avatarUrl = String(req.body.avatarUrl || '').trim();
    const updated = await User.findByIdAndUpdate(
      req.user.id,
      { avatarUrl },
      { new: true }
    ).select('-password');
    if (!updated) {
      return res.status(404).json({ message: 'ইউজার পাওয়া যায়নি।' });
    }
    return res.json({ status: 'ok', user: updated });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'প্রোফাইল ছবি আপডেট করা যায়নি।' });
  }
});

app.post('/api/users/:id/follow', ensureDb, verifyToken, async (req, res) => {
  try {
    const myId = String(req.user.id);
    const targetId = String(req.params.id);

    if (!targetId || myId === targetId) {
      return res.status(400).json({ message: 'নিজেকে ফলো করা যাবে না।' });
    }

    const me = await User.findById(myId);
    const target = await User.findById(targetId);
    if (!me || !target) {
      return res.status(404).json({ message: 'ইউজার পাওয়া যায়নি।' });
    }

    const list = Array.isArray(me.following) ? [...me.following] : [];
    const alreadyFollowing = list.includes(targetId);

    const updatedFollowing = alreadyFollowing
      ? list.filter((id) => id !== targetId)
      : [...list, targetId];

    me.following = updatedFollowing;
    await me.save();

    return res.json({
      status: 'ok',
      following: !alreadyFollowing,
      followingIds: updatedFollowing
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ফলো আপডেট করা যায়নি।' });
  }
});

app.get('/api/my-videos', ensureDb, verifyToken, async (req, res) => {
  try {
    const myId = String(req.user.id);
    const myUsername = String(req.user.username || '');
    const docs = await Video.find({
      $or: [{ userId: myId }, { username: myUsername }]
    }).sort({ createdAt: -1 });

    return res.json({
      videos: docs.map((d) => ({
        id: String(d._id),
        userId: d.userId || '',
        author: d.author,
        username: d.username,
        caption: d.caption,
        videoUrl: d.videoUrl,
        duration: d.duration || 0,
        likes: Array.isArray(d.likedBy) ? d.likedBy.length : d.likes || 0,
        comments: Array.isArray(d.comments) ? d.comments : [],
        guidelineViolation: Boolean(d.guidelineViolation),
        monetizationEligible: d.monetizationEligible !== false,
        guidelineNotice:
          d.guidelineNotice ||
          'কমিউনিটি গাইডলাইন অনুযায়ী সঠিক রয়েছে; ভিডিওটি মনিটাইজেশনের জন্য যোগ্য।'
      }))
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'নিজের ভিডিওগুলো লোড করা যায়নি।' });
  }
});

app.get('/videos', async (req, res) => {
  if (!dbReady || mongoose.connection.readyState !== 1) {
    return res.json([]);
  }
  try {
    const docs = await Video.find().sort({ createdAt: -1 });
    return res.json(
      docs.map((d) => ({
        id: String(d._id),
        userId: d.userId || '',
        author: d.author,
        username: d.username,
        caption: d.caption,
        videoUrl: d.videoUrl,
        duration: d.duration || 0,
        likes: Array.isArray(d.likedBy) ? d.likedBy.length : d.likes || 0,
        likedBy: Array.isArray(d.likedBy) ? d.likedBy : [],
        comments: Array.isArray(d.comments) ? d.comments : [],
        guidelineViolation: Boolean(d.guidelineViolation),
        monetizationEligible: d.monetizationEligible !== false,
        guidelineNotice:
          d.guidelineNotice ||
          'কমিউনিটি গাইডলাইন অনুযায়ী সঠিক রয়েছে; ভিডিওটি মনিটাইজেশনের জন্য যোগ্য।'
      }))
    );
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ভিডিও লোড করা যায়নি।' });
  }
});

app.post('/upload', ensureDb, verifyToken, upload.single('video'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'ভিডিও ফাইল পাওয়া যায়নি।' });
    }

    const captionText = String(req.body.caption || '').trim();
    const guidelineCheck = checkCommunityGuidelines(captionText);

    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          resource_type: 'video',
          folder: 'bahid_reels',
          chunk_size: 6000000
        },
        (error, result) => (error ? reject(error) : resolve(result))
      );
      stream.end(req.file.buffer);
    });

    const videoDuration = Number(uploadResult.duration || 0);
    if (videoDuration > 600) {
      if (uploadResult.public_id) {
        await cloudinary.uploader.destroy(uploadResult.public_id, { resource_type: 'video' }).catch(() => {});
      }
      return res.status(400).json({
        message: 'ভিডিওটি ১০ মিনিটের (৬০০ সেকেন্ডের) বেশি হয়ে গেছে। সর্বোচ্চ ১০ মিনিটের ভিডিও আপলোড করা যাবে।'
      });
    }

    const name = req.user.username || 'bahid_reels';
    const created = await Video.create({
      userId: String(req.user.id || ''),
      author: name,
      username: name,
      caption: captionText,
      videoUrl: uploadResult.secure_url,
      publicId: uploadResult.public_id || '',
      duration: videoDuration,
      guidelineViolation: guidelineCheck.violated,
      monetizationEligible: guidelineCheck.monetizationEligible,
      guidelineNotice: guidelineCheck.reason
    });

    return res.status(201).json({
      status: 'ok',
      guidelineStatus: {
        violated: created.guidelineViolation,
        monetizationEligible: created.monetizationEligible,
        notice: created.guidelineNotice
      },
      video: {
        id: String(created._id),
        userId: created.userId,
        author: created.author,
        username: created.username,
        caption: created.caption,
        videoUrl: created.videoUrl,
        duration: created.duration,
        likes: created.likes,
        comments: created.comments,
        guidelineViolation: created.guidelineViolation,
        monetizationEligible: created.monetizationEligible,
        guidelineNotice: created.guidelineNotice
      }
    });
  } catch (err) {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: 'ভিডিও ফাইলের সাইজ ২০০ MB-এর বেশি হয়ে গেছে।' });
    }
    console.error('Upload error:', err);
    return res.status(500).json({ message: 'ভিডিও আপলোড করা যায়নি।' });
  }
});

app.post('/videos/:id/guideline-check', ensureDb, verifyToken, async (req, res) => {
  try {
    const violated = Boolean(req.body.violated);
    const customReason = String(req.body.reason || '').trim();

    const monetizationEligible = !violated;
    const guidelineNotice = violated
      ? customReason || 'কমিউনিটি গাইডলাইন ভঙ্গ করা হয়েছে। এই ভিডিওর জন্য কোনো মনিটাইজেশন দেওয়া হবে না।'
      : customReason || 'কমিউনিটি গাইডলাইন অনুযায়ী সঠিক রয়েছে; ভিডিওটি মনিটাইজেশনের জন্য যোগ্য।';

    const updated = await Video.findByIdAndUpdate(
      req.params.id,
      {
        guidelineViolation: violated,
        monetizationEligible,
        guidelineNotice
      },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    }

    return res.json({
      status: 'ok',
      video: {
        id: String(updated._id),
        guidelineViolation: updated.guidelineViolation,
        monetizationEligible: updated.monetizationEligible,
        guidelineNotice: updated.guidelineNotice
      }
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'গাইডলাইন স্ট্যাটাস আপডেট করা যায়নি।' });
  }
});

app.post('/videos/:id/like', ensureDb, verifyToken, async (req, res) => {
  try {
    const userId = String(req.user.id);
    const doc = await Video.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });

    const currentLikedBy = Array.isArray(doc.likedBy) ? [...doc.likedBy] : [];
    const alreadyLiked = currentLikedBy.includes(userId);

    let updatedLikedBy;
    let liked;

    if (req.body.action === 'unlike' || alreadyLiked) {
      updatedLikedBy = currentLikedBy.filter((id) => id !== userId);
      liked = false;
    } else {
      updatedLikedBy = [...currentLikedBy, userId];
      liked = true;
    }

    doc.likedBy = updatedLikedBy;
    doc.likes = updatedLikedBy.length;
    await doc.save();

    return res.json({
      status: 'ok',
      liked,
      likes: doc.likes
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'লাইক আপডেট করা যায়নি।' });
  }
});

app.post('/videos/:id/comment', ensureDb, async (req, res) => {
  try {
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ message: 'কমেন্ট লিখুন।' });

    const updated = await Video.findByIdAndUpdate(
      req.params.id,
      { $push: { comments: text } },
      { new: true }
    );
    if (!updated) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    return res.json({ status: 'ok', comments: updated.comments });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'কমেন্ট যোগ করা যায়নি।' });
  }
});

app.delete('/videos/:id', ensureDb, verifyToken, async (req, res) => {
  try {
    const doc = await Video.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    if (doc.publicId) {
      await cloudinary.uploader.destroy(doc.publicId, { resource_type: 'video' }).catch(() => {});
    }
    await Video.findByIdAndDelete(req.params.id);
    return res.json({ status: 'ok', message: 'ভিডিও মুছে ফেলা হয়েছে।' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ভিডিও মুছতে সমস্যা হয়েছে।' });
  }
});

app.get('/api/users', ensureDb, verifyToken, async (req, res) => {
  try {
    const users = await User.find({ _id: { $ne: req.user.id } }).select('_id username avatarUrl');
    return res.json({ users });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ইউজার তালিকা আনা যায়নি।' });
  }
});

app.post('/api/messages', ensureDb, verifyToken, async (req, res) => {
  try {
    const receiverId = String(req.body.receiverId || '').trim();
    const text = String(req.body.text || '').trim();
    if (!receiverId || !text) {
      return res.status(400).json({ message: 'প্রাপক ও মেসেজ দিন।' });
    }
    const msg = await Message.create({ senderId: String(req.user.id), receiverId, text });
    return res.status(201).json({ status: 'ok', message: msg });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'মেসেজ পাঠানো যায়নি।' });
  }
});

app.get('/api/messages/:otherUserId', ensureDb, verifyToken, async (req, res) => {
  try {
    const myId = String(req.user.id);
    const otherId = String(req.params.otherUserId);
    const messages = await Message.find({
      $or: [
        { senderId: myId, receiverId: otherId },
        { senderId: otherId, receiverId: myId }
      ]
    }).sort({ createdAt: 1 });
    return res.json({ messages });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'মেসেজ লোড করা যায়নি।' });
  }
});

const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

server.requestTimeout = 10 * 60 * 1000;
server.headersTimeout = 10 * 60 * 1000 + 5000;
