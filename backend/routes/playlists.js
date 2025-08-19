const express = require('express');
const Playlist = require('../models/Playlist');
const Media = require('../models/Media');
const { authenticate, optionalAuth, requirePlaylistPermission } = require('../middleware/auth');

const router = express.Router();

// Middleware to load playlist and check access
const loadPlaylist = async (req, res, next) => {
  try {
    const playlist = await Playlist.findById(req.params.id)
      .populate('owner', 'username avatar')
      .populate('collaborators.user', 'username avatar')
      .populate('media.mediaId', 'title artist duration thumbnailUrl type')
      .populate('media.addedBy', 'username avatar');

    if (!playlist) {
      return res.status(404).json({
        success: false,
        message: 'Playlist not found'
      });
    }

    // Check if playlist is accessible
    if (!playlist.isPublic && (!req.user || 
        (!playlist.owner._id.equals(req.user._id) && 
         !playlist.collaborators.some(collab => collab.user._id.equals(req.user._id))))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied to private playlist'
      });
    }

    req.playlist = playlist;
    next();
  } catch (error) {
    console.error('Load playlist error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while loading playlist'
    });
  }
};

// @route   GET /api/playlists
// @desc    Get all public playlists with filtering and pagination
// @access  Public
router.get('/', optionalAuth, async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      search,
      genre,
      mood,
      sortBy = 'createdAt',
      sortOrder = 'desc',
      featured = false
    } = req.query;

    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    let playlists;

    if (featured === 'true') {
      playlists = await Playlist.findFeatured(limitNum);
    } else if (search) {
      playlists = await Playlist.searchPlaylists(search, {
        limit: limitNum,
        skip,
        sortBy,
        sortOrder: sortOrder === 'desc' ? -1 : 1
      });
    } else {
      const options = {
        limit: limitNum,
        skip,
        sortBy,
        sortOrder: sortOrder === 'desc' ? -1 : 1
      };

      playlists = await Playlist.findPublic(options);
    }

    // Apply additional filters
    if (genre) {
      playlists = playlists.filter(playlist => 
        playlist.genre && playlist.genre.toLowerCase().includes(genre.toLowerCase())
      );
    }

    if (mood) {
      playlists = playlists.filter(playlist => playlist.mood === mood);
    }

    // Get total count for pagination (simplified for filtered results)
    const total = playlists.length;

    res.json({
      success: true,
      data: {
        playlists,
        pagination: {
          currentPage: pageNum,
          totalPages: Math.ceil(total / limitNum),
          totalItems: total,
          itemsPerPage: limitNum,
          hasNextPage: pageNum < Math.ceil(total / limitNum),
          hasPrevPage: pageNum > 1
        }
      }
    });
  } catch (error) {
    console.error('Get playlists error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching playlists'
    });
  }
});

// @route   GET /api/playlists/my-playlists
// @desc    Get current user's playlists
// @access  Private
router.get('/my-playlists', authenticate, async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc'
    } = req.query;

    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    const sortOptions = {};
    sortOptions[sortBy] = sortOrder === 'desc' ? -1 : 1;

    const playlists = await Playlist.find({
      owner: req.user._id,
      isActive: true
    })
      .sort(sortOptions)
      .limit(limitNum)
      .skip(skip)
      .populate('media.mediaId', 'title artist duration thumbnailUrl type')
      .lean();

    const total = await Playlist.countDocuments({
      owner: req.user._id,
      isActive: true
    });

    res.json({
      success: true,
      data: {
        playlists,
        pagination: {
          currentPage: pageNum,
          totalPages: Math.ceil(total / limitNum),
          totalItems: total,
          itemsPerPage: limitNum,
          hasNextPage: pageNum < Math.ceil(total / limitNum),
          hasPrevPage: pageNum > 1
        }
      }
    });
  } catch (error) {
    console.error('Get my playlists error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching your playlists'
    });
  }
});

// @route   GET /api/playlists/trending
// @desc    Get trending playlists
// @access  Public
router.get('/trending', async (req, res) => {
  try {
    const { days = 7, limit = 20 } = req.query;

    const playlists = await Playlist.getTrending(parseInt(days), parseInt(limit));

    res.json({
      success: true,
      data: {
        playlists
      }
    });
  } catch (error) {
    console.error('Get trending playlists error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching trending playlists'
    });
  }
});

// @route   GET /api/playlists/:id
// @desc    Get single playlist by ID
// @access  Public/Private
router.get('/:id', optionalAuth, loadPlaylist, async (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        playlist: req.playlist
      }
    });
  } catch (error) {
    console.error('Get playlist by ID error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching playlist'
    });
  }
});

// @route   POST /api/playlists
// @desc    Create new playlist
// @access  Private
router.post('/', authenticate, async (req, res) => {
  try {
    const {
      name,
      description,
      isPublic = false,
      isCollaborative = false,
      coverImage,
      tags,
      genre,
      mood
    } = req.body;

    if (!name) {
      return res.status(400).json({
        success: false,
        message: 'Playlist name is required'
      });
    }

    const playlist = new Playlist({
      name,
      description,
      owner: req.user._id,
      isPublic,
      isCollaborative,
      coverImage,
      tags: Array.isArray(tags) ? tags : (tags ? tags.split(',').map(tag => tag.trim()) : []),
      genre,
      mood
    });

    await playlist.save();

    // Update user stats
    req.user.stats.playlistsCreated += 1;
    await req.user.save();

    // Populate the response
    await playlist.populate('owner', 'username avatar');

    res.status(201).json({
      success: true,
      message: 'Playlist created successfully',
      data: {
        playlist
      }
    });
  } catch (error) {
    console.error('Create playlist error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while creating playlist'
    });
  }
});

// @route   PUT /api/playlists/:id
// @desc    Update playlist metadata
// @access  Private (Owner or collaborator with edit permission)
router.put('/:id', authenticate, loadPlaylist, requirePlaylistPermission('canEdit'), async (req, res) => {
  try {
    const {
      name,
      description,
      isPublic,
      isCollaborative,
      coverImage,
      tags,
      genre,
      mood
    } = req.body;

    const playlist = req.playlist;

    // Update fields
    if (name !== undefined) playlist.name = name;
    if (description !== undefined) playlist.description = description;
    if (isPublic !== undefined) playlist.isPublic = isPublic;
    if (isCollaborative !== undefined) playlist.isCollaborative = isCollaborative;
    if (coverImage !== undefined) playlist.coverImage = coverImage;
    if (tags !== undefined) playlist.tags = Array.isArray(tags) ? tags : tags.split(',').map(tag => tag.trim());
    if (genre !== undefined) playlist.genre = genre;
    if (mood !== undefined) playlist.mood = mood;

    await playlist.save();

    res.json({
      success: true,
      message: 'Playlist updated successfully',
      data: {
        playlist
      }
    });
  } catch (error) {
    console.error('Update playlist error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while updating playlist'
    });
  }
});

// @route   DELETE /api/playlists/:id
// @desc    Delete playlist (soft delete)
// @access  Private (Owner only)
router.delete('/:id', authenticate, loadPlaylist, async (req, res) => {
  try {
    const playlist = req.playlist;

    // Only owner can delete
    if (!playlist.owner._id.equals(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only the playlist owner can delete it'
      });
    }

    // Soft delete
    playlist.isActive = false;
    await playlist.save();

    res.json({
      success: true,
      message: 'Playlist deleted successfully'
    });
  } catch (error) {
    console.error('Delete playlist error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while deleting playlist'
    });
  }
});

// @route   POST /api/playlists/:id/media
// @desc    Add media to playlist
// @access  Private (Owner or collaborator with add permission)
router.post('/:id/media', authenticate, loadPlaylist, requirePlaylistPermission('canAdd'), async (req, res) => {
  try {
    const { mediaId, position } = req.body;

    if (!mediaId) {
      return res.status(400).json({
        success: false,
        message: 'Media ID is required'
      });
    }

    // Check if media exists and is accessible
    const media = await Media.findById(mediaId);
    if (!media) {
      return res.status(404).json({
        success: false,
        message: 'Media not found'
      });
    }

    if (!media.isPublic && !media.uploadedBy.equals(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Cannot add private media to playlist'
      });
    }

    await req.playlist.addMedia(mediaId, req.user._id, position);

    // Populate the updated playlist
    await req.playlist.populate('media.mediaId', 'title artist duration thumbnailUrl type');
    await req.playlist.populate('media.addedBy', 'username avatar');

    res.json({
      success: true,
      message: 'Media added to playlist successfully',
      data: {
        playlist: req.playlist
      }
    });
  } catch (error) {
    console.error('Add media to playlist error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error while adding media to playlist'
    });
  }
});

// @route   DELETE /api/playlists/:id/media/:mediaId
// @desc    Remove media from playlist
// @access  Private (Owner or collaborator with remove permission)
router.delete('/:id/media/:mediaId', authenticate, loadPlaylist, requirePlaylistPermission('canRemove'), async (req, res) => {
  try {
    await req.playlist.removeMedia(req.params.mediaId);

    res.json({
      success: true,
      message: 'Media removed from playlist successfully'
    });
  } catch (error) {
    console.error('Remove media from playlist error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error while removing media from playlist'
    });
  }
});

// @route   PUT /api/playlists/:id/media/:mediaId/position
// @desc    Reorder media in playlist
// @access  Private (Owner or collaborator with reorder permission)
router.put('/:id/media/:mediaId/position', authenticate, loadPlaylist, requirePlaylistPermission('canReorder'), async (req, res) => {
  try {
    const { newPosition } = req.body;

    if (newPosition === undefined || newPosition < 0) {
      return res.status(400).json({
        success: false,
        message: 'Valid new position is required'
      });
    }

    await req.playlist.reorderMedia(req.params.mediaId, newPosition);

    res.json({
      success: true,
      message: 'Media reordered successfully'
    });
  } catch (error) {
    console.error('Reorder media error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error while reordering media'
    });
  }
});

// @route   POST /api/playlists/:id/collaborators
// @desc    Add collaborator to playlist
// @access  Private (Owner only)
router.post('/:id/collaborators', authenticate, loadPlaylist, async (req, res) => {
  try {
    const playlist = req.playlist;

    // Only owner can add collaborators
    if (!playlist.owner._id.equals(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only the playlist owner can add collaborators'
      });
    }

    const { userId, permissions } = req.body;

    if (!userId) {
      return res.status(400).json({
        success: false,
        message: 'User ID is required'
      });
    }

    await playlist.addCollaborator(userId, permissions);

    // Populate the updated playlist
    await playlist.populate('collaborators.user', 'username avatar');

    res.json({
      success: true,
      message: 'Collaborator added successfully',
      data: {
        collaborators: playlist.collaborators
      }
    });
  } catch (error) {
    console.error('Add collaborator error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error while adding collaborator'
    });
  }
});

// @route   DELETE /api/playlists/:id/collaborators/:userId
// @desc    Remove collaborator from playlist
// @access  Private (Owner only)
router.delete('/:id/collaborators/:userId', authenticate, loadPlaylist, async (req, res) => {
  try {
    const playlist = req.playlist;

    // Only owner can remove collaborators
    if (!playlist.owner._id.equals(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Only the playlist owner can remove collaborators'
      });
    }

    await playlist.removeCollaborator(req.params.userId);

    res.json({
      success: true,
      message: 'Collaborator removed successfully'
    });
  } catch (error) {
    console.error('Remove collaborator error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error while removing collaborator'
    });
  }
});

// @route   POST /api/playlists/:id/follow
// @desc    Toggle follow playlist
// @access  Private
router.post('/:id/follow', authenticate, loadPlaylist, async (req, res) => {
  try {
    const playlist = req.playlist;

    // Can't follow your own playlist
    if (playlist.owner._id.equals(req.user._id)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot follow your own playlist'
      });
    }

    const wasFollowing = playlist.followers.includes(req.user._id);
    await playlist.toggleFollow(req.user._id);

    res.json({
      success: true,
      message: wasFollowing ? 'Playlist unfollowed' : 'Playlist followed',
      data: {
        following: !wasFollowing,
        followCount: playlist.stats.followCount
      }
    });
  } catch (error) {
    console.error('Toggle follow playlist error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while toggling playlist follow'
    });
  }
});

// @route   POST /api/playlists/:id/play
// @desc    Increment playlist play count
// @access  Public
router.post('/:id/play', optionalAuth, loadPlaylist, async (req, res) => {
  try {
    await req.playlist.incrementPlayCount();

    res.json({
      success: true,
      message: 'Playlist play recorded successfully',
      data: {
        playCount: req.playlist.stats.playCount
      }
    });
  } catch (error) {
    console.error('Record playlist play error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while recording playlist play'
    });
  }
});

module.exports = router;

