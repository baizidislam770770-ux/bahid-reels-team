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

if (process.env.MONGODB_URI) {
  mongoose
    .connect(process.env.MONGODB_URI)
    .then(() => console.log('MongoDB connected'))
    .catch((err) => console.error('MongoDB connection error:', err));
}

function buildUniqueHandle(email, phone) {
  const baseSource = email
    ? email.split('@')[0]
    : phone
      ? `user_${phone.replace(/\D/g, '').slice(-6)}`
      : 'user';
  const cleanBase = baseSource.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() || 'user';
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return `${cleanBase.slice(0, 14)}_${suffix}`;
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

// শুধু জিমেইল বা ফোন নাম্বার (ও পাসওয়ার্ড) দিয়ে অ্যাকাউন্ট খোলা
app.post('/api/auth/signup', async (req, res) => {
  try {
    const rawEmail = String(req.body.email || '').trim().toLowerCase();
    const rawPhone = String(req.body.phone || '').trim();
    const password = String(req.body.password || '');

    if (!rawEmail && !rawPhone) {
      return res.status(400).json({ message: 'জিমেইল অথবা ফোন নাম্বার দিন।' });
    }

    if (password.length < 6) {
      return res.status(400).json({ message: 'পাসওয়ার্ড অন্তত ৬ অক্ষরের হতে হবে।' });
    }

    const queryConditions = [];
    if (rawEmail) queryConditions.push({ email: rawEmail });
    if (rawPhone) queryConditions.push({ phone: rawPhone });

    const existingContactUser = await User.findOne({ $or: queryConditions });
    if (existingContactUser) {
      return res.status(409).json({
        message: 'এই জিমেইল বা ফোন নাম্বার দিয়ে আগে থেকেই অ্যাকাউন্ট আছে। লগইন করুন।'
      });
    }

    let finalUsername = String(req.body.username || '').trim();
    if (!finalUsername) {
      finalUsername = buildUniqueHandle(rawEmail, rawPhone);
    }

    const nameTaken = await User.findOne({ username: finalUsername });
    if (nameTaken) {
      finalUsername = buildUniqueHandle(rawEmail, rawPhone);
    }

    const created = await User.create({
      username: finalUsername,
      email: rawEmail,
      phone: rawPhone,
      password
    });

    const token = jwt.sign(
      { id: String(created._id), username: created.username },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      status: 'ok',
      message: 'অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে!',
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
    console.error('Signup error:', err);
    return res.status(500).json({ message: 'সাইন আপ করতে সমস্যা হয়েছে।' });
  }
});

// জিমেইল, ফোন নাম্বার বা ইউজারনেম দিয়ে লগইন
app.post('/api/auth/login', async (req, res) => {
  try {
    const identifier = String(req.body.emailOrUsername || '').trim();
    const password = String(req.body.password || '');

    if (!identifier || !password) {
      return res.status(400).json({ message: 'জিমেইল/ফোন নাম্বার এবং পাসওয়ার্ড দিন।' });
    }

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
    console.error('Login error:', err);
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
