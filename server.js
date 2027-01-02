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

let isDbConnected = false;

if (process.env.MONGODB_URI) {
  mongoose
    .connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 6000 })
    .then(() => {
      isDbConnected = true;
      console.log('MongoDB connected');
    })
    .catch((err) => {
      isDbConnected = false;
      console.error('MongoDB connection error:', err.message);
    });
}

mongoose.connection.on('connected', () => {
  isDbConnected = true;
});

mongoose.connection.on('disconnected', () => {
  isDbConnected = false;
});

const memoryUsers = [];
const memoryVideos = [];
const memoryMessages = [];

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
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ message: 'টোকেন সঠিক নয় বা মেয়াদ শেষ হয়েছে।' });
  }
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.post('/api/auth/signup', async (req, res) => {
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

    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo) {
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
          message: 'আগে থেকে থাকা অ্যাকাউন্টে যুক্ত হয়েছে!',
          token,
          user: {
            id: String(exists._id),
            username: exists.username,
            email: exists.email,
            phone: exists.phone,
            avatarUrl: exists.avatarUrl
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
    }

    const memExists = memoryUsers.find(
      (u) => (email && u.email === email) || (phone && u.phone === phone)
    );
    if (memExists) {
      const token = jwt.sign(
        { id: memExists.id, username: memExists.username },
        JWT_SECRET,
        { expiresIn: '365d' }
      );
      return res.status(200).json({
        status: 'ok',
        message: 'অ্যাকাউন্ট সক্রিয় হয়েছে!',
        token,
        user: {
          id: memExists.id,
          username: memExists.username,
          email: memExists.email,
          phone: memExists.phone,
          avatarUrl: memExists.avatarUrl
        }
      });
    }

    const username = buildHandle(email, phone);
    const memUser = {
      id: `mem_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      username,
      email,
      phone,
      password,
      avatarUrl: ''
    };
    memoryUsers.push(memUser);

    const token = jwt.sign(
      { id: memUser.id, username: memUser.username },
      JWT_SECRET,
      { expiresIn: '365d' }
    );

    return res.status(201).json({
      status: 'ok',
      message: 'অ্যাকাউন্ট তৈরি হয়েছে!',
      token,
      user: {
        id: memUser.id,
        username: memUser.username,
        email: memUser.email,
        phone: memUser.phone,
        avatarUrl: memUser.avatarUrl
      }
    });
  } catch (err) {
    console.error('Signup error:', err);
    return res.status(500).json({ message: 'সাইন আপ করতে সমস্যা হয়েছে।' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const identifier = String(req.body.emailOrUsername || '').trim();
    const password = String(req.body.password || '');
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo) {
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
          avatarUrl: user.avatarUrl
        }
      });
    }

    const memUser = memoryUsers.find(
      (u) =>
        u.username === identifier ||
        (u.email && u.email === identifier.toLowerCase()) ||
        (u.phone && u.phone === identifier)
    );

    if (!memUser || memUser.password !== password) {
      return res.status(401).json({ message: 'তথ্য বা পাসওয়ার্ড সঠিক নয়।' });
    }

    const token = jwt.sign(
      { id: memUser.id, username: memUser.username },
      JWT_SECRET,
      { expiresIn: '365d' }
    );

    return res.json({
      status: 'ok',
      message: 'লগইন সফল হয়েছে!',
      token,
      user: {
        id: memUser.id,
        username: memUser.username,
        email: memUser.email,
        phone: memUser.phone,
        avatarUrl: memUser.avatarUrl
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ message: 'লগইন করতে সমস্যা হয়েছে।' });
  }
});

app.get('/api/auth/me', verifyToken, async (req, res) => {
  try {
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;
    if (canUseMongo && !String(req.user.id).startsWith('mem_')) {
      const user = await User.findById(req.user.id).select('-password');
      if (user) return res.json({ user });
    }

    const memUser = memoryUsers.find((u) => u.id === req.user.id);
    if (memUser) {
      return res.json({
        user: {
          id: memUser.id,
          username: memUser.username,
          email: memUser.email,
          phone: memUser.phone,
          avatarUrl: memUser.avatarUrl
        }
      });
    }

    return res.json({
      user: {
        id: String(req.user.id),
        username: req.user.username || 'bahid_user',
        email: '',
        phone: '',
        avatarUrl: ''
      }
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'তথ্য আনতে সমস্যা হয়েছে।' });
  }
});

app.post('/api/auth/avatar', verifyToken, async (req, res) => {
  try {
    const avatarUrl = String(req.body.avatarUrl || '').trim();
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo && !String(req.user.id).startsWith('mem_')) {
      const updated = await User.findByIdAndUpdate(
        req.user.id,
        { avatarUrl },
        { new: true }
      ).select('-password');
      if (updated) return res.json({ status: 'ok', user: updated });
    }

    const memUser = memoryUsers.find((u) => u.id === req.user.id);
    if (memUser) {
      memUser.avatarUrl = avatarUrl;
      return res.json({ status: 'ok', user: memUser });
    }

    return res.json({ status: 'ok' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'প্রোফাইল ছবি আপডেট করা যায়নি।' });
  }
});

app.get('/videos', async (req, res) => {
  try {
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;
    if (canUseMongo) {
      const docs = await Video.find().sort({ createdAt: -1 });
      return res.json(
        docs.map((d) => ({
          id: String(d._id),
          author: d.author,
          username: d.username,
          caption: d.caption,
          videoUrl: d.videoUrl,
          likes: d.likes || 0,
          comments: Array.isArray(d.comments) ? d.comments : []
        }))
      );
    }
    return res.json(memoryVideos);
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
        (error, result) => (error ? reject(error) : resolve(result))
      );
      stream.end(req.file.buffer);
    });

    const name = req.user.username || 'bahid_reels';
    const caption = String(req.body.caption || '').trim();
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo) {
      const created = await Video.create({
        author: name,
        username: name,
        caption,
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
    }

    const item = {
      id: `vid_${Date.now()}`,
      author: name,
      username: name,
      caption,
      videoUrl: uploadResult.secure_url,
      publicId: uploadResult.public_id || '',
      likes: 0,
      comments: []
    };
    memoryVideos.unshift(item);
    return res.status(201).json({ status: 'ok', video: item });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ভিডিও আপলোড করা যায়নি।' });
  }
});

app.post('/videos/:id/like', async (req, res) => {
  try {
    const step = req.body.action === 'unlike' ? -1 : 1;
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo && !String(req.params.id).startsWith('vid_')) {
      const updated = await Video.findByIdAndUpdate(
        req.params.id,
        { $inc: { likes: step } },
        { new: true }
      );
      if (!updated) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
      if (updated.likes < 0) {
        updated.likes = 0;
        await updated.save();
      }
      return res.json({ status: 'ok', likes: updated.likes });
    }

    const vid = memoryVideos.find((v) => v.id === req.params.id);
    if (!vid) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    vid.likes = Math.max(0, (vid.likes || 0) + step);
    return res.json({ status: 'ok', likes: vid.likes });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'লাইক আপডেট করা যায়নি।' });
  }
});

app.post('/videos/:id/comment', async (req, res) => {
  try {
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ message: 'কমেন্ট লিখুন।' });
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo && !String(req.params.id).startsWith('vid_')) {
      const updated = await Video.findByIdAndUpdate(
        req.params.id,
        { $push: { comments: text } },
        { new: true }
      );
      if (!updated) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
      return res.json({ status: 'ok', comments: updated.comments });
    }

    const vid = memoryVideos.find((v) => v.id === req.params.id);
    if (!vid) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    vid.comments.push(text);
    return res.json({ status: 'ok', comments: vid.comments });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'কমেন্ট যোগ করা যায়নি।' });
  }
});

app.delete('/videos/:id', verifyToken, async (req, res) => {
  try {
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;
    if (canUseMongo && !String(req.params.id).startsWith('vid_')) {
      const doc = await Video.findById(req.params.id);
      if (!doc) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
      if (doc.publicId) {
        await cloudinary.uploader.destroy(doc.publicId, { resource_type: 'video' }).catch(() => {});
      }
      await Video.findByIdAndDelete(req.params.id);
      return res.json({ status: 'ok', message: 'ভিডিও মুছে ফেলা হয়েছে।' });
    }

    const idx = memoryVideos.findIndex((v) => v.id === req.params.id);
    if (idx === -1) return res.status(404).json({ message: 'ভিডিও পাওয়া যায়নি।' });
    memoryVideos.splice(idx, 1);
    return res.json({ status: 'ok', message: 'ভিডিও মুছে ফেলা হয়েছে।' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'ভিডিও মুছতে সমস্যা হয়েছে।' });
  }
});

app.get('/api/users', verifyToken, async (req, res) => {
  try {
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;
    if (canUseMongo) {
      const users = await User.find({ _id: { $ne: req.user.id } }).select('_id username avatarUrl');
      return res.json({ users });
    }
    const users = memoryUsers
      .filter((u) => u.id !== req.user.id)
      .map((u) => ({ _id: u.id, username: u.username, avatarUrl: u.avatarUrl }));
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

    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;
    if (canUseMongo && !String(req.user.id).startsWith('mem_')) {
      const msg = await Message.create({ senderId: String(req.user.id), receiverId, text });
      return res.status(201).json({ status: 'ok', message: msg });
    }

    const msg = {
      senderId: String(req.user.id),
      receiverId,
      text,
      createdAt: new Date().toISOString()
    };
    memoryMessages.push(msg);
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
    const canUseMongo = isDbConnected && mongoose.connection.readyState === 1;

    if (canUseMongo && !myId.startsWith('mem_')) {
      const messages = await Message.find({
        $or: [
          { senderId: myId, receiverId: otherId },
          { senderId: otherId, receiverId: myId }
        ]
      }).sort({ createdAt: 1 });
      return res.json({ messages });
    }

    const messages = memoryMessages.filter(
      (m) =>
        (m.senderId === myId && m.receiverId === otherId) ||
        (m.senderId === otherId && m.receiverId === myId)
    );
    return res.json({ messages });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'মেসেজ লোড করা যায়নি।' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
