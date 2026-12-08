import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  _id: String,
  searchJobId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  key: { type: String, required: true },
  queryProgress: mongoose.Schema.Types.Mixed
}, { versionKey: false, bufferCommands: false });

export const BulkSearchCheckpoint = mongoose.model('BulkSearchCheckpoint', schema);
