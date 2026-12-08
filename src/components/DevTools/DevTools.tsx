import {
  Box,
  Button,
  Divider,
  FormControlLabel,
  IconButton,
  Popover,
  Theme,
  Tooltip,
  Typography,
  alpha,
  useTheme
} from '@mui/material';
import BugReportIcon from '@mui/icons-material/BugReport';
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTranslation } from 'react-i18next';
import { GxSwitch } from '../../shared/components/GxSwitch';
import { useDevToolsStore } from '../../stores/DevToolsStore';
import { useTranscriptLayerStore } from '../../stores/TranscriptLayerStore';
import { DevToolsHud } from './DevToolsHud';
import { useZarrValidation, ZarrValidatorDialog } from './ZarrValidator';

export const DevTools = () => {
  const theme = useTheme();
  const sx = styles(theme);
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [isValidatorOpen, setIsValidatorOpen] = useState(false);
  const zarrValidation = useZarrValidation();

  const [isHudOn, toggleHud, showImageTileBoundaries, toggleImageTileBoundaries] = useDevToolsStore(
    useShallow((store) => [
      store.isHudOn,
      store.toggleHud,
      store.showImageTileBoundaries,
      store.toggleImageTileBoundaries
    ])
  );
  const showTilesBoundries = useTranscriptLayerStore((store) => store.showTilesBoundries);

  const toggleTranscriptTileBoundaries = () =>
    useTranscriptLayerStore.setState({ showTilesBoundries: !showTilesBoundries, showTilesData: !showTilesBoundries });

  const options = [
    { label: t('devTools.statsHud'), checked: isHudOn, onChange: toggleHud },
    { label: t('devTools.imageTileBoundaries'), checked: showImageTileBoundaries, onChange: toggleImageTileBoundaries },
    {
      label: t('devTools.transcriptTileBoundaries'),
      checked: showTilesBoundries,
      onChange: toggleTranscriptTileBoundaries
    }
  ];
  const isAnyOptionOn = options.some((option) => option.checked);

  return (
    <>
      <Tooltip
        title={t('devTools.tooltip')}
        arrow
      >
        <IconButton
          onClick={(event) => setAnchorEl(event.currentTarget)}
          size="small"
          sx={{ ...sx.devToolsButton, ...(isAnyOptionOn && sx.devToolsButtonActive) }}
        >
          <BugReportIcon />
        </IconButton>
      </Tooltip>
      <Popover
        open={!!anchorEl}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        sx={sx.popover}
      >
        <Box sx={sx.contentContainer}>
          <Typography sx={sx.title}>{t('devTools.title')}</Typography>
          <Typography sx={sx.subtitle}>{t('devTools.subtitle')}</Typography>
          {options.map((option) => (
            <FormControlLabel
              key={option.label}
              label={option.label}
              control={
                <GxSwitch
                  size="small"
                  checked={option.checked}
                  onChange={option.onChange}
                />
              }
              sx={sx.option}
            />
          ))}
          <Divider sx={sx.divider} />
          <Button
            variant="outlined"
            size="small"
            disabled={!zarrValidation.canValidate}
            onClick={() => {
              setAnchorEl(null);
              setIsValidatorOpen(true);
            }}
            sx={sx.validateButton}
          >
            {zarrValidation.isRunning ? t('devTools.zarrValidation.running') : t('devTools.zarrValidation.open')}
          </Button>
        </Box>
      </Popover>
      {isHudOn && <DevToolsHud />}
      <ZarrValidatorDialog
        isOpen={isValidatorOpen}
        onClose={() => setIsValidatorOpen(false)}
        validation={zarrValidation}
      />
    </>
  );
};

const styles = (theme: Theme) => ({
  devToolsButton: {
    position: 'absolute',
    top: '10px',
    right: '130px',
    color: theme.palette.gx.mediumGrey[300],
    '&:hover': {
      backgroundColor: alpha(theme.palette.gx.mediumGrey[300], 0.1)
    }
  },
  devToolsButtonActive: {
    color: theme.palette.gx.accent.greenBlue
  },
  popover: {
    '& .MuiPopover-paper': {
      backgroundColor: theme.palette.background.paper,
      color: theme.palette.text.primary,
      borderRadius: '10px'
    }
  },
  contentContainer: {
    padding: '12px 16px',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '260px'
  },
  title: {
    fontWeight: 700
  },
  subtitle: {
    color: theme.palette.text.secondary,
    marginBottom: '8px'
  },
  option: {
    marginLeft: 0,
    gap: '4px'
  },
  divider: {
    margin: '8px 0'
  },
  validateButton: {
    minHeight: '36px',
    fontSize: '14px',
    color: theme.palette.gx.accent.greenBlue,
    borderColor: theme.palette.gx.accent.greenBlue
  }
});
