const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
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

if (process.env.MONGODB_URI) {
  mongoose
    .connect(process.env.MONGODB_URI)
    .then(() => console.log('MongoDB connected'))
    .catch((err) => console.error('MongoDB connection error:', err));
}

const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, trim: true },
    email: { type: String, default: '', trim: true, lowercase: true },
    phone: { type: String, default: '', trim: true },
    password: { type: String, required: true },
    avatarUrl: { type: String, default: '' }
  },
  { timestamps: true }
);

const videoSchema = new mongoose.Schema(
  {
    author: { type: String, required: true },
    username: { type: String, required: true },
    caption: { type: String, default: '' },
    videoUrl: { type: String, required: true },
    publicId: { type: String, default: '' },
    likes: { type: Number, default: 0 },
    comments: { type: [String], default: [] }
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
  limits: { fileSize: 100 * 1024 * 1024 }
});

const pendingVerifications = new Map();

// ১. ইউজারের জিমেইলে কোড পাঠানোর ফাংশন
async function sendEmailOtp(email, code) {
  if (!process.env.EMAIL_API_URL || !process.env.EMAIL_API_KEY) {
    console.warn('EMAIL_API_URL বা EMAIL_API_KEY সেট করা নেই।');
    return { delivered: false, reason: 'ইমেইল সার্ভিস কনফিগার করা নেই।' };
  }

  const res = await fetch(process.env.EMAIL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.EMAIL_API_KEY}`
    },
    body: JSON.stringify({
      to: email,
      subject: 'BAHID REELS Verification Code',
      text: `আপনার ভেরিফিকেশন কোড: ${code} (৫ মিনিট পর্যন্ত কার্যকর)`
    })
  });

  return { delivered: res.ok, reason: res.ok ? '' : 'ইমেইল পাঠানো যায়নি।' };
}

// ২. ইউজারের মোবাইল নাম্বারে SMS কোড পাঠানোর ফাংশন
async function sendSmsOtp(phone, code) {
  if (!process.env.SMS_API_URL || !process.env.SMS_API_KEY) {
    console.warn('SMS_API_URL বা SMS_API_KEY সেট করা নেই।');
    return { delivered: false, reason: 'SMS সার্ভিস কনফিগার করা নেই।' };
  }

  const res = await fetch(process.env.SMS_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.SMS_API_KEY}`
    },
    body: JSON.stringify({
      to: phone,
      message: `BAHID REELS ভেরিফিকেশন কোড: ${code}`
    })
  });

  return { delivered: res.ok, reason: res.ok ? '' : 'SMS পাঠানো যায়নি।' };
}

async function sendVerificationCode({ contactType, contactValue, code }) {
  if (contactType === 'phone') {
    return sendSmsOtp(contactValue, code);
  }
  return sendEmailOtp(contactValue, code);
}

function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

  if (!token) {
    return res.status(401).json({ message: 'লগইন টোকেন পাওয়া যায়নি।' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ message: 'টোকেনটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।' });
  }
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// কোড পাঠানো
app.post('/api/auth/send-code', async (req, res) => {
  try {
    const contactType = req.body.contactType === 'phone' ? 'phone' : 'email';
    const contactValue = String(req.body.contactValue || '').trim();

    if (!contactValue) {
      return res.status(400).json({ message: 'জিমেইল বা মোবাইল নাম্বার দিন।' });
    }

    const code = String(crypto.randomInt(100000, 999999));
    const expiresAt = Date.now() + 5 * 60 * 1000;

    const delivery = await sendVerificationCode({ contactType, contactValue, code });
    if (!delivery.delivered) {
      return res.status(503).json({
        message: delivery.reason || 'কোড পাঠানোর সার্ভিস এখনো চালু করা হয়নি।'
      });
    }

    pendingVerifications.set(contactValue.toLowerCase(), {
      contactType,
      code,
      expiresAt
    });

    return res.json({
      status: 'ok',
      message: contactType === 'phone'
        ? 'আপনার মোবাইল নাম্বারে ভেরিফিকেশন কোড পাঠানো হয়েছে।'
        : 'আপনার জিমেইলে ভেরিফিকেশন কোড পাঠানো হয়েছে।'
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'কোড পাঠাতে সমস্যা হয়েছে।' });
  }
});

// কোড যাচাই
app.post('/api/auth/verify-code', (req, res) => {
  const contactValue = String(req.body.contactValue || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();

  const record = pendingVerifications.get(contactValue);
  if (!record) {
    return res.status(400).json({ message: 'আগে কোড পাঠান।' });
  }

  if (Date.now() > record.expiresAt) {
    pendingVerifications.delete(contactValue);
    return res.status(400).json({ message: 'কোডের মেয়াদ শেষ হয়ে গেছে।' });
  }

  if (record.code !== code) {
    return res.status(400).json({ message: 'কোডটি সঠিক নয়।' });
  }

  return res.json({
    status: 'ok',
    verified: true,
    message: 'কোড যাচাই সফল হয়েছে।'
  });
});

// সাইন আপ
app.post('/api/auth/signup', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');
    const otpCode = String(req.body.otpCode || '').trim();

    if (!username || !password || (!email && !phone)) {
      return res.status(400).json({ message: 'প্রয়োজনীয় তথ্য পূরণ করুন।' });
    }

    const contactKey = (phone || email).toLowerCase();
    const record = pendingVerifications.get(contactKey);

    if (!record) {
      return res.status(400).json({ message: 'আগে ভেরিফিকেশন কোড পাঠান ও যাচাই করুন।' });
    }

    if (Date.now() > record.expiresAt) {
      pendingVerifications.delete(contactKey);
      return res.status(400).json({ message: 'কোডের মেয়াদ শেষ হয়ে গেছে।' });
    }

    if (!otpCode || record.code !== otpCode) {
      return res.status(400).json({ message: 'সঠিক ভেরিফিকেশন কোড দিন।' });
    }

    pendingVerifications.delete(contactKey);

    const existingUser = await User.findOne({ username });
    if (existingUser) {
      return res.status(409).json({ message: 'এই ইউজারনেমটি ইতিমধ্যে ব্যবহৃত হয়েছে।' });
    }

    const created = await User.create({
      username,
      email,
      phone,
      password
    });

    const token = jwt.sign(
      { id: String(created._id), username: created.username },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      status: 'ok',
      message: 'অ্যাকাউন্ট তৈরি হয়েছে!',
      token,
      user: {
        id: String(created._id),
        username: created.username,
        email: created.email,
        phone: created.phone,
        avatarUrl: created.avatarUrl
      }
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'সাইন আপ করতে সমস্যা হয়েছে।' });
  }
});

// লগইন
app.post('/api/auth/login', async (req, res) => {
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
      { expiresIn: '7d' }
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
        avatarUrl: user.avatarUrl
      }
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'লগইন করতে সমস্যা হয়েছে।' });
  }
});

app.get('/api/auth/me', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) {
      return res.status(404).json({ message: 'ইউজার পাওয়া যায়নি।' });
    }
    return res.json({ user });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'তথ্য আনতে সমস্যা হয়েছে।' });
  }
});

app.post('/api/auth/avatar', verifyToken, async (req, res) => {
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

app.get('/videos', async (req, res) => {
  try {
    const docs = await Video.find().sort({ createdAt: -1 });
    const formatted = docs.map((d) => ({
      id: String(d._id),
      author: d.author,
      username: d.username,
      caption: d.caption,
      videoUrl: d.videoUrl,
      likes: d.likes || 0,
      comments: Array.isArray(d.comments) ? d.comments : []
    }));
    return res.json(formatted);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ভিডিও লোড করা যায়নি।' });
  }
});

app.post('/upload', verifyToken, upload.single('video'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'ভিডিও ফাইল পাওয়া যায়নি।' });
    }

    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { resource_type: 'video', folder: 'bahid_reels' },
        (error, result) => {
          if (error) reject(error);
          else resolve(result);
        }
      );
      stream.end(req.file.buffer);
    });

    const authorName = req.user.username || 'bahid_reels';
    const created = await Video.create({
      author: authorName,
      username: authorName,
      caption: String(req.body.caption || '').trim(),
      videoUrl: uploadResult.secure_url,
      publicId: uploadResult.public_id || ''
    });

    return res.status(201).json({
      status: 'ok',
      video: {
        id: String(created._id),
        author: created.author,
        username: created.username,
        caption: created.caption,
        videoUrl: created.videoUrl,
        likes: created.likes,
        comments: created.comments
      }
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ভিডিও আপলোড করা যায়নি।' });
  }
});

app.post('/videos/:id/like', async (req, res) => {
  try {
    const action = req.body.action === 'unlike' ? -1 : 1;
    const updated = await Video.findByIdAndUpdate(
      req.params.id,
      { $inc: { likes: action } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    }
    if (updated.likes < 0) {
      updated.likes = 0;
      await updated.save();
    }
    return res.json({ status: 'ok', likes: updated.likes });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'লাইক আপডেট করা যায়নি।' });
  }
});

app.post('/videos/:id/comment', async (req, res) => {
  try {
    const text = String(req.body.text || '').trim();
    if (!text) {
      return res.status(400).json({ message: 'কমেন্ট লিখুন।' });
    }
    const updated = await Video.findByIdAndUpdate(
      req.params.id,
      { $push: { comments: text } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    }
    return res.json({ status: 'ok', comments: updated.comments });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'কমেন্ট যোগ করা যায়নি।' });
  }
});

app.delete('/videos/:id', verifyToken, async (req, res) => {
  try {
    const doc = await Video.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    }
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

app.get('/api/users', verifyToken, async (req, res) => {
  try {
    const users = await User.find({ _id: { $ne: req.user.id } }).select('_id username avatarUrl');
    return res.json({ users });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ইউজার তালিকা আনা যায়নি।' });
  }
});

app.post('/api/messages', verifyToken, async (req, res) => {
  try {
    const receiverId = String(req.body.receiverId || '').trim();
    const text = String(req.body.text || '').trim();

    if (!receiverId || !text) {
      return res.status(400).json({ message: 'প্রাপক ও মেসেজ দিন।' });
    }

    const msg = await Message.create({
      senderId: String(req.user.id),
      receiverId,
      text
    });

    return res.status(201).json({ status: 'ok', message: msg });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'মেসেজ পাঠানো যায়নি।' });
  }
});

app.get('/api/messages/:otherUserId', verifyToken, async (req, res) => {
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

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
